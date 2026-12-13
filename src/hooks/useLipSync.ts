import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { AudioDspConfig, LipSyncFrame } from '../types/presenter';
import { estimateBilabialClosure } from '../lib/persianText';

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
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  const isPlayingRef = useRef(false);
  const activeSentenceRef = useRef('');
  const playbackStartTimeRef = useRef(0);
  const playbackDurationRef = useRef(1);

  // Browser TTS synthetic oscillator state
  const synthActiveRef = useRef(false);
  const synthWordPulseRef = useRef(0);
  const synthStartMsRef = useRef(0);

  // Reusable zero-GC lip-sync frame output
  const frameRef = useRef<LipSyncFrame>({
    isPlaying: false,
    jaw: 0,
    funnel: 0,
    wide: 0,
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
        new Promise<void>((resolve) => window.setTimeout(resolve, 180)),
      ]);
      return (ctx.state as AudioContextState) === 'running';
    } catch {
      return false;
    }
  }, []);

  const unlockAudio = useCallback(async () => {
    const ctx = ensureDspChain();
    if (ctx && ctx.state === 'suspended') {
      await safeResumeContext(ctx);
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
      gain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.01); // smooth ~30ms ramp
    }
  }, []);

  const resetFrame = useCallback(() => {
    const f = frameRef.current;
    f.isPlaying = false;
    f.jaw = 0;
    f.funnel = 0;
    f.wide = 0;
    f.closure = 0;
    f.energy = 0;
    f.bands[0] = 0;
    f.bands[1] = 0;
    f.bands[2] = 0;
    f.bands[3] = 0;
    f.bands[4] = 0;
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

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    resetFrame();
  }, [resetFrame]);

  const playBuffer = useCallback(
    async (
      arrayBuffer: ArrayBuffer,
      sentenceText = '',
      dsp: Partial<AudioDspConfig> = {},
      onAudioStart?: () => void,
    ): Promise<void> => {
      const ctx = ensureDspChain(dsp);
      if (!ctx || !lowShelfRef.current) {
        onAudioStart?.();
        return;
      }

      const isRunning = await safeResumeContext(ctx);

      // Stop any previous node without clearing caller's flow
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

      const cloned = arrayBuffer.slice(0);
      const audioBuffer = await ctx.decodeAudioData(cloned);
      const speed = dsp.speed ?? DEFAULT_DSP.speed ?? 1.03;
      const durationSec = Math.max(0.25, audioBuffer.duration / speed);

      // If browser AudioContext is blocked/headless, run timed visual + synthetic lip-sync envelope
      if (!isRunning) {
        activeSentenceRef.current = sentenceText;
        playbackDurationRef.current = durationSec;
        synthStartMsRef.current = performance.now();
        synthWordPulseRef.current = 1;
        synthActiveRef.current = true;
        isPlayingRef.current = true;
        onAudioStart?.();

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
            synthActiveRef.current = false;
            isPlayingRef.current = false;
            activeSentenceRef.current = '';
            resetFrame();
            resolve();
          };
          cancelPendingSpeechRef.current = finish;
          timerId = window.setTimeout(finish, Math.round(durationSec * 1000));
        });
      }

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
        const safetyTimer = window.setTimeout(finish, Math.round(durationSec * 1000) + 900);

        source.onended = finish;

        try {
          onAudioStart?.();
          source.start(0);
        } catch {
          finish();
        }
      });
    },
    [ensureDspChain, resetFrame, safeResumeContext],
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
      const faVoice = voices.find((v) => v.lang.toLowerCase().startsWith('fa'));
      if (faVoice) {
        utterance.voice = faVoice;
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
          Math.min(16000, Math.max(2800, sentenceText.length * 130)),
        );

        utterance.onstart = () => {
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
          if (voices.length === 0) {
            window.clearTimeout(safetyTimeout);
            minPaceTimer = window.setTimeout(finish, estimatedMs);
          } else {
            window.speechSynthesis.speak(utterance);
          }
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
      out.jaw *= 0.65;
      out.funnel *= 0.65;
      out.wide *= 0.65;
      out.closure *= 0.5;
      out.energy *= 0.65;
      if (out.energy < 0.008) {
        out.jaw = 0;
        out.funnel = 0;
        out.wide = 0;
        out.closure = 0;
        out.energy = 0;
        out.bands = [...EMPTY_BANDS] as [number, number, number, number, number];
      } else {
        for (let i = 0; i < 5; i++) out.bands[i] *= 0.65;
      }
      return out;
    }

    // Synthetic browser SpeechSynthesis fallback vowel oscillator
    if (synthActiveRef.current) {
      const elapsedSec = (performance.now() - synthStartMsRef.current) / 1000;
      const progress = Math.min(1, elapsedSec / Math.max(0.4, playbackDurationRef.current));
      synthWordPulseRef.current = Math.max(0.35, synthWordPulseRef.current * 0.94);

      const syllableWave = 0.5 + 0.5 * Math.sin(elapsedSec * 14.5);
      const secondaryWave = 0.5 + 0.5 * Math.sin(elapsedSec * 9.3 + 1.4);
      const closure = estimateBilabialClosure(activeSentenceRef.current, progress);
      const closureDamp = 1 - closure * 0.78;
      const env = synthWordPulseRef.current * (0.45 + 0.55 * syllableWave) * closureDamp;

      out.isPlaying = true;
      out.jaw = Math.min(1, env * 0.85);
      out.funnel = Math.min(1, secondaryWave * env * 0.65);
      out.wide = Math.min(1, (1 - secondaryWave * 0.6) * env * 0.55);
      out.closure = closure;
      out.energy = Math.min(1, env * 0.88);
      out.bands[0] = Math.min(1, env * 0.75);
      out.bands[1] = Math.min(1, out.jaw);
      out.bands[2] = Math.min(1, out.funnel * 1.1);
      out.bands[3] = Math.min(1, out.wide * 1.15);
      out.bands[4] = Math.min(1, env * 0.55);
      return out;
    }

    // Real-time Web Audio API formant extraction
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

    const rawEnergy = f1Raw * 0.45 + f2Raw * 0.35 + f3Raw * 0.2;

    if (rawEnergy < 0.045) {
      out.isPlaying = true;
      out.jaw = 0;
      out.funnel = 0;
      out.wide = 0;
      out.closure = 0;
      out.energy = 0;
      out.bands[0] = 0;
      out.bands[1] = 0;
      out.bands[2] = 0;
      out.bands[3] = 0;
      out.bands[4] = 0;
      return out;
    }

    const elapsed = Math.max(0, ctx.currentTime - playbackStartTimeRef.current);
    const progress = Math.min(1, elapsed / Math.max(0.2, playbackDurationRef.current));
    const closure = estimateBilabialClosure(activeSentenceRef.current, progress);
    const closureFactor = 1 - closure * 0.72;

    const jawNorm = Math.min(1, Math.pow(Math.min(1, f1Raw * 1.95), 0.85)) * closureFactor;
    let funnelNorm = Math.min(1, f2Raw * 2.15) * closureFactor;
    if (jawNorm > 0.72) {
      funnelNorm *= 1 - (jawNorm - 0.72) * 1.5;
    }
    const wideNorm = Math.min(1, f3Raw * 2.45) * closureFactor;

    out.isPlaying = true;
    out.jaw = Math.max(0, Math.min(1, jawNorm));
    out.funnel = Math.max(0, Math.min(1, funnelNorm));
    out.wide = Math.max(0, Math.min(1, wideNorm));
    out.closure = closure;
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
