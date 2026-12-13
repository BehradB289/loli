import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioDspConfig, CharacterConfig } from '../types/presenter';
import { splitPersianSentences } from '../lib/persianText';

interface LipSyncControls {
  unlockAudio: () => Promise<void>;
  playBuffer: (
    arrayBuffer: ArrayBuffer,
    sentenceText?: string,
    dsp?: Partial<AudioDspConfig>,
    onAudioStart?: () => void,
  ) => Promise<void>;
  playBrowserSpeech: (
    sentenceText: string,
    speakingRate?: number,
    onAudioStart?: () => void,
  ) => Promise<void>;
  stopPlayback: () => void;
}

type TtsFetchResult =
  | { kind: 'wav'; buffer: ArrayBuffer; speedOverride?: number }
  | { kind: 'fallback' };

export function useSpeechQueue(
  lipSync: LipSyncControls,
  character: CharacterConfig | null,
) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [currentCaption, setCurrentCaption] = useState('');
  const [lastSpokenText, setLastSpokenText] = useState('');

  const generationIdRef = useRef(0);
  const captionTimerRef = useRef<number | null>(null);
  const wavCacheRef = useRef<Map<string, ArrayBuffer>>(new Map());
  const abortControllersRef = useRef<Set<AbortController>>(new Set());

  const clearCaptionTimer = useCallback(() => {
    if (captionTimerRef.current !== null) {
      window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
  }, []);

  const abortInFlightFetches = useCallback(() => {
    for (const ctrl of abortControllersRef.current) {
      try {
        ctrl.abort();
      } catch {
        // Ignore
      }
    }
    abortControllersRef.current.clear();
  }, []);

  /** Atomic barge-in / interrupt state machine. */
  const interruptSpeech = useCallback(() => {
    generationIdRef.current += 1;
    clearCaptionTimer();
    abortInFlightFetches();
    lipSync.stopPlayback();
    setIsSpeaking(false);
    setCurrentCaption('');
  }, [abortInFlightFetches, clearCaptionTimer, lipSync]);

  const fetchSentenceAudio = useCallback(
    async (sentence: string, genId: number): Promise<TtsFetchResult> => {
      const voiceName = character?.voiceName || 'Leda';
      const speakingRate = character?.speakingRate ?? 1.03;
      const directorPrompt = character?.voiceDirectorPrompt;
      const cacheKey = `${voiceName}:${speakingRate}:${sentence}`;

      const cached = wavCacheRef.current.get(cacheKey);
      if (cached) {
        return { kind: 'wav', buffer: cached, speedOverride: speakingRate };
      }

      const controller = new AbortController();
      abortControllersRef.current.add(controller);

      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text: sentence,
            voiceName,
            directorPrompt,
            speakingRate,
          }),
        });

        if (genId !== generationIdRef.current) {
          return { kind: 'fallback' };
        }

        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('audio/wav')) {
          const buffer = await res.arrayBuffer();
          if (buffer.byteLength > 44) {
            // Keep cache bounded to 40 sentences
            if (wavCacheRef.current.size >= 40) {
              const oldestKey = wavCacheRef.current.keys().next().value;
              if (oldestKey) wavCacheRef.current.delete(oldestKey);
            }
            wavCacheRef.current.set(cacheKey, buffer);

            let speedOverride = speakingRate;
            const dspHeader = res.headers.get('X-Audio-Dsp');
            if (dspHeader) {
              try {
                const parsed = JSON.parse(dspHeader) as { speed?: number };
                if (typeof parsed.speed === 'number' && Number.isFinite(parsed.speed)) {
                  speedOverride = parsed.speed;
                }
              } catch {
                // Keep default
              }
            }
            return { kind: 'wav', buffer, speedOverride };
          }
        }

        return { kind: 'fallback' };
      } catch {
        return { kind: 'fallback' };
      } finally {
        abortControllersRef.current.delete(controller);
      }
    },
    [character],
  );

  const speak = useCallback(
    async (
      fullText: string,
      options?: {
        rememberForReplay?: boolean;
        onComplete?: (completedNormally: boolean) => void;
      },
    ): Promise<boolean> => {
      const sentences = splitPersianSentences(fullText);
      if (sentences.length === 0) {
        options?.onComplete?.(true);
        return true;
      }

      // Cancel any running speech atomically before starting the new turn
      interruptSpeech();
      const myGenId = generationIdRef.current;

      if (options?.rememberForReplay !== false) {
        setLastSpokenText(fullText);
      }

      setIsSpeaking(true);
      await lipSync.unlockAudio();

      const baseDsp: Partial<AudioDspConfig> = {
        ...(character?.audioDsp || {}),
        speed: character?.speakingRate ?? 1.03,
      };

      // Prefetch map for lookahead pipelining (current + next 2 sentences)
      const prefetchPromises = new Map<number, Promise<TtsFetchResult>>();
      const schedulePrefetch = (idx: number) => {
        if (idx < sentences.length && !prefetchPromises.has(idx)) {
          prefetchPromises.set(idx, fetchSentenceAudio(sentences[idx], myGenId));
        }
      };

      schedulePrefetch(0);
      schedulePrefetch(1);

      let completedNormally = true;

      for (let i = 0; i < sentences.length; i++) {
        if (myGenId !== generationIdRef.current) {
          completedNormally = false;
          break;
        }

        // Prefetch upcoming sentences while playing current sentence
        schedulePrefetch(i + 1);
        schedulePrefetch(i + 2);

        const sentence = sentences[i];
        const fetched = await (prefetchPromises.get(i) ?? fetchSentenceAudio(sentence, myGenId));

        if (myGenId !== generationIdRef.current) {
          completedNormally = false;
          break;
        }

        const commitCaption = () => {
          if (myGenId === generationIdRef.current) {
            clearCaptionTimer();
            setCurrentCaption(sentence);
          }
        };

        if (fetched.kind === 'wav') {
          try {
            await lipSync.playBuffer(
              fetched.buffer,
              sentence,
              { ...baseDsp, speed: fetched.speedOverride ?? baseDsp.speed },
              commitCaption,
            );
          } catch {
            if (myGenId === generationIdRef.current) {
              await lipSync.playBrowserSpeech(sentence, baseDsp.speed ?? 1.03, commitCaption);
            }
          }
        } else {
          await lipSync.playBrowserSpeech(sentence, baseDsp.speed ?? 1.03, commitCaption);
        }

        if (myGenId !== generationIdRef.current) {
          completedNormally = false;
          break;
        }
      }

      if (myGenId === generationIdRef.current) {
        setIsSpeaking(false);
        clearCaptionTimer();
        captionTimerRef.current = window.setTimeout(() => {
          if (myGenId === generationIdRef.current) {
            setCurrentCaption('');
          }
        }, 3400);
      }

      options?.onComplete?.(completedNormally);
      return completedNormally;
    },
    [character, clearCaptionTimer, fetchSentenceAudio, interruptSpeech, lipSync],
  );

  const interruptRef = useRef(interruptSpeech);
  interruptRef.current = interruptSpeech;

  useEffect(() => {
    return () => {
      interruptRef.current();
    };
  }, []);

  return {
    isSpeaking,
    currentCaption,
    lastSpokenText,
    speak,
    interruptSpeech,
  };
}
