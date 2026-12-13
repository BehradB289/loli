import { useCallback, useEffect, useRef, useState } from 'react';
import type { SttConfig } from '../types/presenter';
import { normalizePersianText } from '../lib/persianText';

interface UseVoiceInputOptions {
  sttConfig?: SttConfig;
  isLunaSpeaking: boolean;
  isThinking: boolean;
  onTranscript: (text: string) => void;
  onInterruptBeforeListen?: () => void;
}

interface SpeechRecognitionEventLike {
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const MAX_RECORDING_MS = 16000;
const MIN_DURATION_MS = 420;
const ONSET_HOLD_MS = 120;
const CONTINUOUS_REARM_DELAY_MS = 420;

function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export function useVoiceInput({
  sttConfig,
  isLunaSpeaking,
  isThinking,
  onTranscript,
  onInterruptBeforeListen,
}: UseVoiceInputOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isContinuousMode, setIsContinuousMode] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const isContinuousRef = useRef(false);
  const isListeningRef = useRef(false);
  const isBusyRef = useRef(false);
  const useBrowserFallbackRef = useRef(false);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const vadCtxRef = useRef<AudioContext | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const maxTimerRef = useRef<number | null>(null);
  const rearmTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  const onInterruptRef = useRef(onInterruptBeforeListen);
  onTranscriptRef.current = onTranscript;
  onInterruptRef.current = onInterruptBeforeListen;

  const vadThreshold = sttConfig?.vadThreshold ?? 0.03;
  const silenceMs = sttConfig?.silenceMs ?? 1350;
  const autoStopEnabled = sttConfig?.autoStopEnabled ?? true;

  const cleanupHardware = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (maxTimerRef.current !== null) {
      window.clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    if (recorderRef.current) {
      try {
        if (recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // Ignore
      }
      recorderRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      streamRef.current = null;
    }
    if (vadCtxRef.current) {
      try {
        void vadCtxRef.current.close();
      } catch {
        // Ignore
      }
      vadCtxRef.current = null;
    }
    isListeningRef.current = false;
    setIsListening(false);
    setMicLevel(0);
  }, []);

  const startBrowserSpeechRecognition = useCallback(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceError('مرورگر شما از تشخیص گفتار پشتیبانی نمی‌کند.');
      setIsContinuousMode(false);
      isContinuousRef.current = false;
      return;
    }

    cleanupHardware();
    const rec = new SpeechRec();
    rec.lang = 'fa-IR';
    rec.interimResults = false;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    isListeningRef.current = true;
    setIsListening(true);
    setVoiceError(null);

    rec.onresult = (event) => {
      let combined = '';
      for (let i = 0; i < event.results.length; i++) {
        combined += event.results[i]?.[0]?.transcript || '';
      }
      const normalized = normalizePersianText(combined);
      if (normalized) {
        onTranscriptRef.current(normalized);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        setVoiceError('دسترسی به میکروفون داده نشد.');
        setIsContinuousMode(false);
        isContinuousRef.current = false;
      }
    };

    rec.onend = () => {
      if (recognitionRef.current === rec) {
        recognitionRef.current = null;
        isListeningRef.current = false;
        setIsListening(false);
      }
    };

    try {
      rec.start();
    } catch {
      cleanupHardware();
    }
  }, [cleanupHardware]);

  const submitAudioBlob = useCallback(
    async (blob: Blob) => {
      setIsTranscribing(true);
      try {
        const formData = new FormData();
        formData.append('audio', blob, 'luna-voice.webm');
        if (sttConfig?.model) formData.append('model', sttConfig.model);
        if (sttConfig?.asrInstruction) formData.append('asrInstruction', sttConfig.asrInstruction);
        if (sttConfig?.contextHints) formData.append('contextHints', sttConfig.contextHints);
        if (typeof sttConfig?.temperature === 'number') {
          formData.append('temperature', String(sttConfig.temperature));
        }

        const res = await fetch('/api/stt', {
          method: 'POST',
          body: formData,
        });

        const payload = (await res.json().catch(() => ({}))) as {
          transcript?: string;
          fallbackToBrowserSTT?: boolean;
          error?: string;
        };

        if (!res.ok || payload.fallbackToBrowserSTT) {
          useBrowserFallbackRef.current = true;
          setVoiceError('تبدیل صوتی ابری در دسترس نیست؛ حالت تشخیص مرورگر فعال شد.');
          return;
        }

        const clean = normalizePersianText(payload.transcript || '');
        if (clean) {
          onTranscriptRef.current(clean);
        }
      } catch {
        useBrowserFallbackRef.current = true;
        setVoiceError('خطا در ارسال صدا؛ از تشخیص گفتار مرورگر استفاده می‌شود.');
      } finally {
        setIsTranscribing(false);
      }
    },
    [sttConfig],
  );

  const startListening = useCallback(
    async (isAutoRearm = false) => {
      if (isListeningRef.current || isBusyRef.current) return;
      if (!isAutoRearm) {
        setVoiceError(null);
        onInterruptRef.current?.();
      }

      if (useBrowserFallbackRef.current) {
        startBrowserSpeechRecognition();
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        useBrowserFallbackRef.current = true;
        startBrowserSpeechRecognition();
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });

        // Abort if Luna started speaking while awaiting permission
        if (isBusyRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        const mimeType = pickSupportedMimeType();
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        recorderRef.current = recorder;

        const chunks: Blob[] = [];
        const startedAt = performance.now();
        let speechActive = false;
        let onsetStartMs: number | null = null;
        let lastLoudMs = startedAt;
        let peakRms = 0;
        let abortedForEcho = false;

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            chunks.push(ev.data);
          }
        };

        recorder.onstop = () => {
          const duration = performance.now() - startedAt;
          const hadValidSpeech = !abortedForEcho && duration >= MIN_DURATION_MS && peakRms >= vadThreshold;
          const recordedBlob =
            hadValidSpeech && chunks.length > 0
              ? new Blob(chunks, { type: mimeType || 'audio/webm' })
              : null;

          cleanupHardware();

          if (recordedBlob && recordedBlob.size > 0) {
            void submitAudioBlob(recordedBlob);
          } else if (isContinuousRef.current && !isBusyRef.current && !abortedForEcho) {
            // Re-arm quietly if user paused silently in continuous mode
            rearmTimerRef.current = window.setTimeout(() => {
              if (isContinuousRef.current && !isBusyRef.current) {
                void startListening(true);
              }
            }, 350);
          }
        };

        // Web Audio API real-time VAD
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const vadCtx = new AudioCtx();
          vadCtxRef.current = vadCtx;
          const source = vadCtx.createMediaStreamSource(stream);
          const analyser = vadCtx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);

          const timeData = new Uint8Array(analyser.fftSize);
          let lastUiEmit = 0;

          const monitorVad = () => {
            if (!isListeningRef.current || !recorderRef.current) return;

            if (isBusyRef.current) {
              abortedForEcho = true;
              if (recorderRef.current.state !== 'inactive') {
                recorderRef.current.stop();
              }
              return;
            }

            analyser.getByteTimeDomainData(timeData);
            let sumSq = 0;
            for (let i = 0; i < timeData.length; i++) {
              const norm = (timeData[i] - 128) / 128;
              sumSq += norm * norm;
            }
            const rms = Math.sqrt(sumSq / timeData.length);
            if (rms > peakRms) peakRms = rms;

            const now = performance.now();
            if (now - lastUiEmit > 60) {
              lastUiEmit = now;
              setMicLevel(Math.min(1, rms * 5.2));
            }

            if (rms >= vadThreshold) {
              lastLoudMs = now;
              if (!speechActive) {
                if (onsetStartMs === null) {
                  onsetStartMs = now;
                } else if (now - onsetStartMs >= ONSET_HOLD_MS) {
                  speechActive = true;
                }
              }
            } else {
              onsetStartMs = null;
              if (autoStopEnabled && speechActive && rms < 0.025 && now - lastLoudMs >= silenceMs) {
                if (recorderRef.current.state !== 'inactive') {
                  recorderRef.current.stop();
                }
                return;
              }
            }

            rafIdRef.current = requestAnimationFrame(monitorVad);
          };

          rafIdRef.current = requestAnimationFrame(monitorVad);
        }

        isListeningRef.current = true;
        setIsListening(true);
        recorder.start(150);

        maxTimerRef.current = window.setTimeout(() => {
          if (recorderRef.current && recorderRef.current.state !== 'inactive') {
            recorderRef.current.stop();
          }
        }, MAX_RECORDING_MS);
      } catch (err) {
        cleanupHardware();
        const name = (err as DOMException)?.name;
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setVoiceError('دسترسی به میکروفون داده نشد.');
        } else {
          setVoiceError('امکان دسترسی به میکروفون وجود ندارد.');
        }
        setIsContinuousMode(false);
        isContinuousRef.current = false;
      }
    },
    [
      autoStopEnabled,
      cleanupHardware,
      silenceMs,
      startBrowserSpeechRecognition,
      submitAudioBlob,
      vadThreshold,
    ],
  );

  const stopListening = useCallback(() => {
    if (rearmTimerRef.current !== null) {
      window.clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    } else {
      cleanupHardware();
    }
  }, [cleanupHardware]);

  const toggleMic = useCallback(() => {
    if (isListeningRef.current) {
      stopListening();
    } else {
      void startListening(false);
    }
  }, [startListening, stopListening]);

  const toggleContinuousMode = useCallback(() => {
    const next = !isContinuousRef.current;
    isContinuousRef.current = next;
    setIsContinuousMode(next);
    setVoiceError(null);

    if (next) {
      if (!isBusyRef.current && !isListeningRef.current) {
        void startListening(false);
      }
    } else {
      stopListening();
    }
  }, [startListening, stopListening]);

  // Half-Duplex Anti-Echo Lock & Continuous Auto-Rearm
  useEffect(() => {
    const busy = isLunaSpeaking || isThinking;
    isBusyRef.current = busy;

    if (rearmTimerRef.current !== null) {
      window.clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }

    if (busy) {
      // Immediately suspend mic so Luna never transcribes her own speakers
      if (isListeningRef.current) {
        cleanupHardware();
      }
    } else if (isContinuousRef.current && !isTranscribing && !isListeningRef.current) {
      rearmTimerRef.current = window.setTimeout(() => {
        if (isContinuousRef.current && !isBusyRef.current && !isListeningRef.current) {
          void startListening(true);
        }
      }, CONTINUOUS_REARM_DELAY_MS);
    }
  }, [cleanupHardware, isLunaSpeaking, isThinking, isTranscribing, startListening]);

  useEffect(() => {
    return () => {
      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
      }
      cleanupHardware();
    };
  }, [cleanupHardware]);

  return {
    isListening,
    isTranscribing,
    isContinuousMode,
    micLevel,
    voiceError,
    clearVoiceError: () => setVoiceError(null),
    toggleMic,
    toggleContinuousMode,
    stopListening,
  };
}
