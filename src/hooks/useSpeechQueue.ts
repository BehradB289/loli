import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioDspConfig, CharacterConfig, ChatAudioDsp } from '../types/presenter';
import { splitTtsChunks } from '../lib/ttsRouting';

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
  const lastDirectAudioRef = useRef<{
    text: string;
    buffer: ArrayBuffer;
    dsp?: ChatAudioDsp;
  } | null>(null);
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
      const voiceName = character?.voiceName || 'Charon';
      const speakingRate = character?.speakingRate ?? 1.0;
      const directorPrompt = character?.voiceDirectorPrompt;
      const cacheKey = `${voiceName}:${speakingRate}:${directorPrompt || ''}:${sentence}`;

      const cached = wavCacheRef.current.get(cacheKey);
      if (cached) {
        return { kind: 'wav', buffer: cached, speedOverride: speakingRate };
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        if (genId !== generationIdRef.current) {
          return { kind: 'fallback' };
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

          if (attempt === 0 && (res.status >= 500 || res.status === 429)) {
            await new Promise<void>((r) => window.setTimeout(r, 380));
            continue;
          }
          return { kind: 'fallback' };
        } catch {
          if (genId !== generationIdRef.current) return { kind: 'fallback' };
          if (attempt === 0) {
            await new Promise<void>((r) => window.setTimeout(r, 380));
            continue;
          }
          return { kind: 'fallback' };
        } finally {
          abortControllersRef.current.delete(controller);
        }
      }

      return { kind: 'fallback' };
    },
    [character],
  );

  /**
   * Play unified WAV audio returned directly from Gemini Live Brain+Voice (/api/chat)
   * without making a redundant /api/tts request.
   */
  const speakAudioBuffer = useCallback(
    async (
      fullText: string,
      wavBuffer: ArrayBuffer,
      dspOverride?: ChatAudioDsp,
      options?: {
        rememberForReplay?: boolean;
        onComplete?: (completedNormally: boolean) => void;
      },
    ): Promise<boolean> => {
      const cleaned = fullText.trim();
      if (!cleaned || wavBuffer.byteLength <= 44) {
        options?.onComplete?.(true);
        return true;
      }

      interruptSpeech();
      const myGenId = generationIdRef.current;

      if (options?.rememberForReplay !== false) {
        setLastSpokenText(cleaned);
        lastDirectAudioRef.current = {
          text: cleaned,
          buffer: wavBuffer,
          dsp: dspOverride,
        };
      }

      setIsSpeaking(true);
      await lipSync.unlockAudio();

      if (myGenId !== generationIdRef.current) {
        options?.onComplete?.(false);
        return false;
      }

      const mergedDsp: Partial<AudioDspConfig> = {
        ...(character?.audioDsp || {}),
        ...(typeof dspOverride?.warmthDb === 'number' ? { warmthDb: dspOverride.warmthDb } : {}),
        ...(typeof dspOverride?.clarityDb === 'number' ? { clarityGainDb: dspOverride.clarityDb } : {}),
        ...(typeof dspOverride?.airDb === 'number' ? { airDb: dspOverride.airDb } : {}),
        speed: dspOverride?.speed ?? character?.speakingRate ?? 1.03,
      };

      const commitCaption = () => {
        if (myGenId === generationIdRef.current) {
          clearCaptionTimer();
          setCurrentCaption(cleaned);
        }
      };

      try {
        await lipSync.playBuffer(wavBuffer, cleaned, mergedDsp, commitCaption);
      } catch {
        if (myGenId === generationIdRef.current) {
          await lipSync.playBrowserSpeech(cleaned, mergedDsp.speed ?? 1.03, commitCaption);
        }
      }

      const completedNormally = myGenId === generationIdRef.current;
      if (completedNormally) {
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
    [character, clearCaptionTimer, interruptSpeech, lipSync],
  );

  const speak = useCallback(
    async (
      fullText: string,
      options?: {
        rememberForReplay?: boolean;
        onComplete?: (completedNormally: boolean) => void;
      },
    ): Promise<boolean> => {
      const cleaned = fullText.trim();
      // Reuse direct Live Brain+Voice WAV instantly when replaying the exact last reply
      if (
        cleaned &&
        lastDirectAudioRef.current &&
        lastDirectAudioRef.current.text === cleaned
      ) {
        return speakAudioBuffer(
          cleaned,
          lastDirectAudioRef.current.buffer,
          lastDirectAudioRef.current.dsp,
          options,
        );
      }

      const chunks = splitTtsChunks(fullText, 220);
      if (chunks.length === 0) {
        options?.onComplete?.(true);
        return true;
      }

      interruptSpeech();
      const myGenId = generationIdRef.current;

      if (options?.rememberForReplay !== false) {
        setLastSpokenText(fullText);
        lastDirectAudioRef.current = null;
      }

      setIsSpeaking(true);
      await lipSync.unlockAudio();

      const baseDsp: Partial<AudioDspConfig> = {
        ...(character?.audioDsp || {}),
        speed: character?.speakingRate ?? 1.03,
      };

      const prefetchPromises = new Map<number, Promise<TtsFetchResult>>();
      const schedulePrefetch = (idx: number) => {
        if (idx < chunks.length && !prefetchPromises.has(idx)) {
          prefetchPromises.set(idx, fetchSentenceAudio(chunks[idx], myGenId));
        }
      };

      let completedNormally = true;

      for (let i = 0; i < chunks.length; i++) {
        if (myGenId !== generationIdRef.current) {
          completedNormally = false;
          break;
        }

        const chunk = chunks[i];
        const fetched = await (prefetchPromises.get(i) ?? fetchSentenceAudio(chunk, myGenId));

        if (myGenId !== generationIdRef.current) {
          completedNormally = false;
          break;
        }

        schedulePrefetch(i + 1);

        const commitCaption = () => {
          if (myGenId === generationIdRef.current) {
            clearCaptionTimer();
            setCurrentCaption(chunk);
          }
        };

        if (fetched.kind === 'wav') {
          try {
            await lipSync.playBuffer(
              fetched.buffer,
              chunk,
              { ...baseDsp, speed: fetched.speedOverride ?? baseDsp.speed },
              commitCaption,
            );
          } catch {
            if (myGenId === generationIdRef.current) {
              await lipSync.playBrowserSpeech(chunk, baseDsp.speed ?? 1.03, commitCaption);
            }
          }
        } else {
          await lipSync.playBrowserSpeech(chunk, baseDsp.speed ?? 1.03, commitCaption);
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
    [character, clearCaptionTimer, fetchSentenceAudio, interruptSpeech, lipSync, speakAudioBuffer],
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
    speakAudioBuffer,
    interruptSpeech,
  };
}
