import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { AudioDspConfig, LipSyncFrame } from '../types/presenter';
import {
  normalizeVisemeBudget,
  samplePersianSyllableViseme,
} from '../lib/persianText';

const EMPTY_BANDS: [number, number, number, number, number] = [0, 0, 0, 0, 0];

const DEFAULT_DSP: AudioDspConfig = {
  lowShelfWarmthHz: 220,
  warmthDb: 0.5,
  clarityPeakingHz: 2800,
  clarityQ: 1.2,
  clarityGainDb: 1.5,
  highShelfAirHz: 7500,
  airDb: 2.5,
  speed: 1.03,
};

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

export function useLipSync(initialMuted = false) {
  const isMutedRef = useRef(initialMuted);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const lowShelfRef = useRef<BiquadFilterNode | null>(null);
  const peakingRef = useRef<BiquadFilterNode | null>(null);
  const highShelfRef = useRef<BiquadFilterNode | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeHtmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeHtmlAudioUrlRef = useRef<string | null>(null);
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  const isPlayingRef = useRef(false);
  const activeSentenceRef = useRef('');
  const playbackStartTimeRef = useRef(0);
  const playbackDurationRef = useRef(1);

  // Synthetic vowel oscillator state (used for HTMLAudioElement fallback & browser SpeechSynthesis)
  const synthActiveRef = useRef(false);
  const synthWordPulseRef = useRef(0);
  const synthStartMsRef = useRef(0);

  // Reusable zero-GC lip-sync frame output
  const frameRef = useRef<LipSyncFrame>({
    isPlaying: false,
    jaw: 0,
    funnel: 0,
    wide: 0,
    aa: 0,
    oh: 0,
    ou: 0,
    ee: 0,
    ih: 0,
    closure: 0,
    energy: 0,
    bands: [0, 0, 0, 0, 0],
  });

  const ensureDspChain = useCallback((dsp: Partial<AudioDspConfig> = {}) => {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return null;

    if (!lowShelfRef.current || !peakingRef.current || !highShelfRef.current || !analyserRef.current || !gainNodeRef.current) {
      const lowShelf = ctx.createBiquadFilter();
      lowShelf.type = 'lowshelf';

      const peaking = ctx.createBiquadFilter();
      peaking.type = 'peaking';

      const highShelf = ctx.createBiquadFilter();
      highShelf.type = 'highshelf';

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.58;

      const gain = ctx.createGain();
      gain.gain.value = isMutedRef.current ? 0 : 1;

      lowShelf.connect(peaking);
      peaking.connect(highShelf);
      highShelf.connect(analyser);
      analyser.connect(gain);
      gain.connect(ctx.destination);

      lowShelfRef.current = lowShelf;
      peakingRef.current = peaking;
      highShelfRef.current = highShelf;
      analyserRef.current = analyser;
      gainNodeRef.current = gain;
      freqDataRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }

    const merged = { ...DEFAULT_DSP, ...dsp };
    const now = ctx.currentTime;
    lowShelfRef.current.frequency.setValueAtTime(merged.lowShelfWarmthHz, now);
    lowShelfRef.current.gain.setValueAtTime(merged.warmthDb, now);

    peakingRef.current.frequency.setValueAtTime(merged.clarityPeakingHz, now);
    peakingRef.current.Q.setValueAtTime(merged.clarityQ, now);
    peakingRef.current.gain.setValueAtTime(merged.clarityGainDb, now);

    highShelfRef.current.frequency.setValueAtTime(merged.highShelfAirHz, now);
    highShelfRef.current.gain.setValueAtTime(merged.airDb, now);

    return ctx;
  }, []);

  const safeResumeContext = useCallback(async (ctx: AudioContext): Promise<boolean> => {
    if (ctx.state === 'running') return true;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
      ]);
      return (ctx.state as AudioContextState) === 'running';
    } catch {
      return false;
    }
  }, []);

  const unlockAudio = useCallback(async () => {
    const ctx = ensureDspChain();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await safeResumeContext(ctx);
    }
    // 1-sample silent buffer unlock for iOS Safari & strict browser autoplay policies
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore if audio sink is unavailable
    }
  }, [ensureDspChain, safeResumeContext]);

  // Unlock on first global pointer/keyboard gesture
  useEffect(() => {
    const onFirstGesture = () => {
      void unlockAudio();
    };
    window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
    window.addEventListener('keydown', onFirstGesture, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, [unlockAudio]);

  const setMuted = useCallback((muted: boolean) => {
    isMutedRef.current = muted;
    const ctx = sharedAudioCtx;
    const gain = gainNodeRef.current;
    if (ctx && gain) {
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.01);
    }
    if (activeHtmlAudioRef.current) {
      activeHtmlAudioRef.current.muted = muted;
    }
  }, []);

  const resetFrame = useCallback(() => {
    const f = frameRef.current;
    f.isPlaying = false;
    f.jaw = 0;
    f.funnel = 0;
    f.wide = 0;
    f.aa = 0;
    f.oh = 0;
    f.ou = 0;
    f.ee = 0;
    f.ih = 0;
    f.closure = 0;
    f.energy = 0;
    f.bands[0] = 0;
    f.bands[1] = 0;
    f.bands[2] = 0;
    f.bands[3] = 0;
    f.bands[4] = 0;
  }, []);

  const cleanupHtmlAudio = useCallback(() => {
    if (activeHtmlAudioRef.current) {
      try {
        activeHtmlAudioRef.current.onended = null;
        activeHtmlAudioRef.current.onerror = null;
        activeHtmlAudioRef.current.pause();
        activeHtmlAudioRef.current.src = '';
      } catch {
        // Ignore
      }
      activeHtmlAudioRef.current = null;
    }
    if (activeHtmlAudioUrlRef.current) {
      URL.revokeObjectURL(activeHtmlAudioUrlRef.current);
      activeHtmlAudioUrlRef.current = null;
    }
  }, []);

  const cancelPendingSpeechRef = useRef<(() => void) | null>(null);

  const stopPlayback = useCallback(() => {
    isPlayingRef.current = false;
    synthActiveRef.current = false;
    activeSentenceRef.current = '';

    if (cancelPendingSpeechRef.current) {
      const cancel = cancelPendingSpeechRef.current;
      cancelPendingSpeechRef.current = null;
      cancel();
    }

    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Already stopped
      }
      activeSourceRef.current = null;
    }

    cleanupHtmlAudio();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    resetFrame();
  }, [cleanupHtmlAudio, resetFrame]);

  const playBuffer = useCallback(
    async (
      arrayBuffer: ArrayBuffer,
      sentenceText = '',
      dsp: Partial<AudioDspConfig> = {},
      onAudioStart?: () => void,
    ): Promise<void> => {
      const ctx = ensureDspChain(dsp);
      const speed = dsp.speed ?? DEFAULT_DSP.speed ?? 1.03;

      // Stop any previous node cleanly
      if (activeSourceRef.current) {
        try {
          activeSourceRef.current.onended = null;
          activeSourceRef.current.stop();
          activeSourceRef.current.disconnect();
        } catch {
          // Ignore
        }
        activeSourceRef.current = null;
      }
      cleanupHtmlAudio();

      const isRunning = ctx ? await safeResumeContext(ctx) : false;

      // Primary path: Web Audio API 3-band studio DSP + real-time FFT formant lip-sync
      if (ctx && lowShelfRef.current && isRunning) {
        try {
          const cloned = arrayBuffer.slice(0);
          const audioBuffer = await ctx.decodeAudioData(cloned);
          const durationSec = Math.max(0.25, audioBuffer.duration / speed);

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.playbackRate.value = speed;
          source.connect(lowShelfRef.current);

          activeSourceRef.current = source;
          activeSentenceRef.current = sentenceText;
          playbackStartTimeRef.current = ctx.currentTime;
          playbackDurationRef.current = durationSec;
          isPlayingRef.current = true;
          synthActiveRef.current = false;

          return new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(safetyTimer);
              if (cancelPendingSpeechRef.current === finish) {
                cancelPendingSpeechRef.current = null;
              }
              if (activeSourceRef.current === source) {
                activeSourceRef.current = null;
                isPlayingRef.current = false;
                activeSentenceRef.current = '';
                resetFrame();
              }
              resolve();
            };

            cancelPendingSpeechRef.current = finish;
            const safetyTimer = window.setTimeout(finish, Math.round(durationSec * 1000) + 4500);
            source.onended = finish;

            try {
              onAudioStart?.();
              source.start(0);
            } catch {
              finish();
            }
          });
        } catch {
          // Fall through to HTMLAudioElement Blob playback
        }
      }

      // Secondary audible path: HTMLAudioElement Blob playback so WAV audio STILL plays audibly
      // even if Web AudioContext was suspended or decoding differed across browsers
      const estimatedDurationSec = Math.max(1.2, sentenceText.length * 0.068);
      activeSentenceRef.current = sentenceText;
      playbackDurationRef.current = estimatedDurationSec;
      synthStartMsRef.current = performance.now();
      synthWordPulseRef.current = 1;
      synthActiveRef.current = true;
      isPlayingRef.current = true;

      return new Promise<void>((resolve) => {
        let settled = false;
        let timerId = 0;

        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timerId);
          if (cancelPendingSpeechRef.current === finish) {
            cancelPendingSpeechRef.current = null;
          }
          cleanupHtmlAudio();
          synthActiveRef.current = false;
          isPlayingRef.current = false;
          activeSentenceRef.current = '';
          resetFrame();
          resolve();
        };

        cancelPendingSpeechRef.current = finish;

        try {
          const blob = new Blob([arrayBuffer], { type: 'audio/wav' });
          const objectUrl = URL.createObjectURL(blob);
          const audio = new Audio(objectUrl);
          audio.playbackRate = Math.min(1.5, Math.max(0.7, speed));
          audio.muted = isMutedRef.current;
          activeHtmlAudioRef.current = audio;
          activeHtmlAudioUrlRef.current = objectUrl;

          audio.onloadedmetadata = () => {
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
              const realDurationSec = audio.duration / audio.playbackRate;
              playbackDurationRef.current = realDurationSec;
              window.clearTimeout(timerId);
              timerId = window.setTimeout(finish, Math.round(realDurationSec * 1000) + 4500);
            }
          };
          audio.onended = finish;
          audio.onerror = () => {
            // Keep brief visual caption pace if headless browser has no audio sink
            window.clearTimeout(timerId);
            timerId = window.setTimeout(finish, Math.round(estimatedDurationSec * 1000));
          };

          onAudioStart?.();
          timerId = window.setTimeout(finish, Math.round(estimatedDurationSec * 1000) + 8000);

          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              // Autoplay blocked or headless audio sink: run timed caption + lip-sync envelope
              window.clearTimeout(timerId);
              timerId = window.setTimeout(finish, Math.round(estimatedDurationSec * 1000));
            });
          }
        } catch {
          onAudioStart?.();
          timerId = window.setTimeout(finish, Math.round(estimatedDurationSec * 1000));
        }
      });
    },
    [cleanupHtmlAudio, ensureDspChain, resetFrame, safeResumeContext],
  );

  const playBrowserSpeech = useCallback(
    async (sentenceText: string, speakingRate = 1.03, onAudioStart?: () => void): Promise<void> => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        onAudioStart?.();
        return;
      }

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(sentenceText);
      utterance.lang = 'fa-IR';
      utterance.rate = Math.min(1.3, Math.max(0.8, speakingRate));
      utterance.pitch = 1.12;
      utterance.volume = isMutedRef.current ? 0 : 1;

      const voices = window.speechSynthesis.getVoices();
      const faVoice =
        voices.find((v) => v.lang.toLowerCase().startsWith('fa')) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('ar'));
      if (faVoice) {
        utterance.voice = faVoice;
        utterance.lang = faVoice.lang;
      }

      activeSentenceRef.current = sentenceText;
      playbackDurationRef.current = Math.max(1.2, sentenceText.length * 0.068);
      synthStartMsRef.current = performance.now();
      synthWordPulseRef.current = 1;
      synthActiveRef.current = true;
      isPlayingRef.current = true;

      return new Promise<void>((resolve) => {
        let settled = false;
        let minPaceTimer: number | null = null;
        let didStart = false;
        const estimatedMs = Math.min(7200, Math.max(2200, sentenceText.length * 52));

        const finish = () => {
          if (settled) return;
          settled = true;
          if (cancelPendingSpeechRef.current === finish) {
            cancelPendingSpeechRef.current = null;
          }
          if (minPaceTimer !== null) {
            window.clearTimeout(minPaceTimer);
            minPaceTimer = null;
          }
          window.clearTimeout(noStartFallback);
          window.clearTimeout(safetyTimeout);
          synthActiveRef.current = false;
          isPlayingRef.current = false;
          activeSentenceRef.current = '';
          resetFrame();
          resolve();
        };

        cancelPendingSpeechRef.current = finish;

        const finishWithMinPace = () => {
          const elapsed = performance.now() - synthStartMsRef.current;
          if (elapsed < 350 && isPlayingRef.current) {
            minPaceTimer = window.setTimeout(finish, Math.max(1200, estimatedMs - elapsed));
          } else {
            finish();
          }
        };

        const safetyTimeout = window.setTimeout(
          finish,
          Math.min(16000, Math.max(3200, sentenceText.length * 135)),
        );

        // If browser has no OS TTS engine (e.g. headless Linux), smoothly finish at natural reading pace
        const noStartFallback = window.setTimeout(() => {
          if (!didStart) {
            minPaceTimer = window.setTimeout(finish, Math.max(1000, estimatedMs - 550));
          }
        }, 550);

        utterance.onstart = () => {
          didStart = true;
          window.clearTimeout(noStartFallback);
          synthStartMsRef.current = performance.now();
          onAudioStart?.();
        };
        utterance.onboundary = () => {
          synthWordPulseRef.current = 1;
        };
        utterance.onend = () => {
          window.clearTimeout(safetyTimeout);
          finishWithMinPace();
        };
        utterance.onerror = () => {
          window.clearTimeout(safetyTimeout);
          finishWithMinPace();
        };

        onAudioStart?.();
        try {
          // ALWAYS invoke speechSynthesis.speak even if getVoices() hasn't populated synchronously yet
          window.speechSynthesis.speak(utterance);
        } catch {
          window.clearTimeout(safetyTimeout);
          minPaceTimer = window.setTimeout(finish, estimatedMs);
        }
      });
    },
    [resetFrame],
  );

  const sampleLipSync = useCallback((): LipSyncFrame => {
    const out = frameRef.current;

    if (!isPlayingRef.current) {
      out.isPlaying = false;
      out.jaw *= 0.62;
      out.funnel *= 0.62;
      out.wide *= 0.62;
      out.aa *= 0.62;
      out.oh *= 0.62;
      out.ou *= 0.62;
      out.ee *= 0.62;
      out.ih *= 0.62;
      out.closure *= 0.5;
      out.energy *= 0.62;
      if (out.energy < 0.008) {
        out.jaw = 0;
        out.funnel = 0;
        out.wide = 0;
        out.aa = 0;
        out.oh = 0;
        out.ou = 0;
        out.ee = 0;
        out.ih = 0;
        out.closure = 0;
        out.energy = 0;
        out.bands = [...EMPTY_BANDS] as [number, number, number, number, number];
      } else {
        for (let i = 0; i < 5; i++) out.bands[i] *= 0.62;
      }
      return out;
    }

    // Syllable-synchronized Persian lip-sync for HTMLAudioElement & browser SpeechSynthesis paths
    if (synthActiveRef.current) {
      const elapsedSec = (performance.now() - synthStartMsRef.current) / 1000;
      const progress = Math.min(0.999, Math.max(0.001, elapsedSec / Math.max(0.4, playbackDurationRef.current)));
      synthWordPulseRef.current = Math.max(0.55, synthWordPulseRef.current * 0.96);

      const syllableWave = 0.55 + 0.45 * Math.sin(elapsedSec * 12.2);
      const amp = Math.min(1, synthWordPulseRef.current * syllableWave);
      const viseme = samplePersianSyllableViseme(activeSentenceRef.current, progress, amp);

      out.isPlaying = true;
      out.aa = viseme.aa;
      out.oh = viseme.oh;
      out.ou = viseme.ou;
      out.ee = viseme.ee;
      out.ih = viseme.ih;
      out.jaw = viseme.aa;
      out.funnel = Math.min(0.5, viseme.oh + viseme.ou);
      out.wide = Math.min(0.5, viseme.ee + viseme.ih);
      out.closure = viseme.closure;
      out.energy = Math.min(1, (viseme.aa + viseme.oh + viseme.ou + viseme.ee + viseme.ih) * 1.65);

      out.bands[0] = Math.min(1, out.energy * 0.72);
      out.bands[1] = Math.min(1, out.aa * 1.9);
      out.bands[2] = Math.min(1, out.funnel * 1.8);
      out.bands[3] = Math.min(1, out.wide * 1.85);
      out.bands[4] = Math.min(1, out.energy * 0.55);
      return out;
    }

    // Real-time Web Audio API formant extraction fused with Persian syllable co-articulation
    const analyser = analyserRef.current;
    const freqData = freqDataRef.current;
    const ctx = sharedAudioCtx;

    if (!analyser || !freqData || !ctx) {
      resetFrame();
      return out;
    }

    analyser.getByteFrequencyData(freqData);
    const binHz = ctx.sampleRate / analyser.fftSize;

    const avgRange = (minHz: number, maxHz: number): number => {
      const startBin = Math.max(1, Math.floor(minHz / binHz));
      const endBin = Math.min(freqData.length - 1, Math.ceil(maxHz / binHz));
      if (endBin < startBin) return 0;
      let sum = 0;
      for (let i = startBin; i <= endBin; i++) {
        sum += freqData[i];
      }
      return sum / ((endBin - startBin + 1) * 255);
    };

    const f1Raw = avgRange(260, 880);
    const f2Raw = avgRange(880, 2200);
    const f3Raw = avgRange(2200, 4600);
    const lowSub = avgRange(120, 260);
    const airHigh = avgRange(4600, 8000);

    const rawEnergy = f1Raw * 0.48 + f2Raw * 0.34 + f3Raw * 0.18;

    if (rawEnergy < 0.048) {
      out.isPlaying = true;
      out.jaw = 0;
      out.funnel = 0;
      out.wide = 0;
      out.aa = 0;
      out.oh = 0;
      out.ou = 0;
      out.ee = 0;
      out.ih = 0;
      out.closure = 1;
      out.energy = 0;
      out.bands[0] = 0;
      out.bands[1] = 0;
      out.bands[2] = 0;
      out.bands[3] = 0;
      out.bands[4] = 0;
      return out;
    }

    // Soft-compressed speech loudness (0..1) so loud peaks never blast the jaw open
    const compressedAmp = Math.min(1, Math.pow(Math.min(1, rawEnergy * 2.15), 0.78));
    const elapsed = Math.max(0, ctx.currentTime - playbackStartTimeRef.current);
    const progress = Math.min(0.999, Math.max(0.001, elapsed / Math.max(0.25, playbackDurationRef.current)));

    // 70% Persian syllable/phoneme precision + 30% live acoustic formant nuance
    const textViseme = samplePersianSyllableViseme(activeSentenceRef.current, progress, compressedAmp);
    const formantTotal = Math.max(1e-4, f1Raw + f2Raw + f3Raw);
    const acousticAa = (f1Raw / formantTotal) * compressedAmp * 0.48;
    const acousticOh = (f2Raw / formantTotal) * compressedAmp * 0.42;
    const acousticEe = (f3Raw / formantTotal) * compressedAmp * 0.38;

    const closureDamp = 1 - textViseme.closure * 0.78;
    const fused = normalizeVisemeBudget(
      {
        aa: (textViseme.aa * 0.74 + acousticAa * 0.26) * closureDamp,
        oh: (textViseme.oh * 0.72 + acousticOh * 0.28) * closureDamp,
        ou: textViseme.ou * 0.84 * closureDamp,
        ee: (textViseme.ee * 0.74 + acousticEe * 0.26) * closureDamp,
        ih: (textViseme.ih * 0.76 + acousticEe * 0.2) * closureDamp,
      },
      0.54,
      0.46,
    );

    out.isPlaying = true;
    out.aa = fused.aa;
    out.oh = fused.oh;
    out.ou = fused.ou;
    out.ee = fused.ee;
    out.ih = fused.ih;
    out.jaw = fused.aa;
    out.funnel = Math.min(0.5, fused.oh + fused.ou);
    out.wide = Math.min(0.5, fused.ee + fused.ih);
    out.closure = textViseme.closure;
    out.energy = Math.min(1, rawEnergy * 2.1);

    out.bands[0] = Math.min(1, lowSub * 1.9);
    out.bands[1] = Math.min(1, f1Raw * 2.1);
    out.bands[2] = Math.min(1, f2Raw * 2.3);
    out.bands[3] = Math.min(1, f3Raw * 2.6);
    out.bands[4] = Math.min(1, airHigh * 3.0);

    return out;
  }, [resetFrame]);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  return useMemo(
    () => ({
      unlockAudio,
      setMuted,
      playBuffer,
      playBrowserSpeech,
      stopPlayback,
      sampleLipSync,
    }),
    [unlockAudio, setMuted, playBuffer, playBrowserSpeech, stopPlayback, sampleLipSync],
  );
}
