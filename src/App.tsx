import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AudioLines, Box } from 'lucide-react';
import type {
  AgentLiveStatus,
  AvatarAction,
  AvatarLoadStatus,
  CameraMode,
  CharacterConfig,
  ChatResponseBody,
  ChatTurn,
  PresenterStatus,
} from './types/presenter';
import type { ThemeMode } from './lib/autumnAtmosphere';
import { detectPersianActionIntent } from './lib/autonomousAgent';
import { SILK_EASE, SPATIAL_SPRING, TACTILE_TAP } from './lib/motion';
import { useLipSync } from './hooks/useLipSync';
import { useSpeechQueue } from './hooks/useSpeechQueue';
import { useVoiceInput } from './hooks/useVoiceInput';
import { Scene3D } from './components/Scene3D';
import type { ActionCommand } from './components/AvatarHead';
import { TopTelemetryBar } from './components/TopTelemetryBar';
import { StageActionBar } from './components/StageActionBar';
import { CaptionOverlay } from './components/CaptionOverlay';
import { ChatDock } from './components/ChatDock';
import { LiquidGlassPanel } from './components/ui/LiquidGlassPanel';

const AUTUMN_ACCENT = '#f97316';

const DEFAULT_CHARACTER: CharacterConfig = {
  characterName: 'Ajdarkhan',
  displayNameFa: 'اژدرخان',
  subtitle: 'همراه هوشمند پژوهش و دانش',
  presetId: 'gemini-gentleman-baritone',
  ttsEngine: 'gemini',
  voiceName: 'Charon',
  speakingRate: 1.0,
  voiceDirectorPrompt:
    'Speak with a deep, warm, resonant masculine baritone voice in fluent natural Persian, like a charismatic, wise, friendly gentleman scholar.',
  audioDsp: {
    lowShelfWarmthHz: 165,
    warmthDb: 2.2,
    clarityPeakingHz: 2400,
    clarityQ: 1.1,
    clarityGainDb: 1.4,
    highShelfAirHz: 6800,
    airDb: 0.8,
  },
  greeting:
    'سلام و عرض ادب! با یاد آیه شریفه «پروردگارا، دانش مرا بیفزا» خیلی خوش اومدی. من اژدرخان هستم، همراه هوشمند پژوهش و دانش؛ هر سؤالی داری بپرس تا با هم بررسیش کنیم.',
  headTouchLines: [
    'آها! مواظب مدل مو و تک‌عینک طلایی اژدرخان باش رفیق! چه سؤال پژوهشی داری؟',
  ],
  fallbackReply: 'الان ارتباطم با سرور اطلاعات قطع شد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
  noKnowledgeReply:
    'توی اطلاعات فعلی پایگاه دانش گیت‌هاب مورد دقیقی درباره این سؤال ثبت نشده. اگر دوست داری سؤال دیگه‌ای بپرس تا بررسی کنم.',
  temperature: 0.45,
  maxTokens: 320,
  systemPrompt: '',
};

function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer | null {
  try {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  } catch {
    return null;
  }
}

export default function App() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const headTouchIndexRef = useRef(0);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      return window.localStorage.getItem('luna_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [character, setCharacter] = useState<CharacterConfig>(DEFAULT_CHARACTER);
  const [cameraMode, setCameraMode] = useState<CameraMode>('upper-body');
  const [isMuted, setIsMuted] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isGreetingBoost, setIsGreetingBoost] = useState(false);
  const [activeGlanceToken, setActiveGlanceToken] = useState(0);
  const [avatarStatus, setAvatarStatus] = useState<AvatarLoadStatus>('probing');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [history, setHistory] = useState<ChatTurn[]>([]);
  const [actionCommand, setActionCommand] = useState<ActionCommand | null>(null);
  const [activeAction, setActiveAction] = useState<AvatarAction | null>(null);
  const actionHighlightTimerRef = useRef<number | null>(null);

  const [isAutonomousMode, setIsAutonomousMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('luna_auto_mode');
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch {
      // Ignore storage read errors
    }
    return true;
  });

  const [agentLiveStatus, setAgentLiveStatus] = useState<AgentLiveStatus>({
    mode: 'explore',
    activeAction: null,
    labelFa: 'نگاه به شما',
    isAutonomousDecision: false,
  });

  // Sync Tailwind v4 .dark class on <html> and persist user choice (Light is primary default)
  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem('luna_theme', theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const handleToggleAutonomous = useCallback(() => {
    setIsAutonomousMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('luna_auto_mode', next ? '1' : '0');
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  // Support ?autostart=1 to enter main stage immediately for automated verification
  const [showWelcomeCurtain, setShowWelcomeCurtain] = useState(() => {
    if (typeof window === 'undefined') return true;
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') !== '1';
  });

  const lipSync = useLipSync(isMuted);
  const speech = useSpeechQueue(lipSync, character);

  // Load character config from /api/content (live GitHub sync if enabled, or bundled static assets)
  useEffect(() => {
    let active = true;
    async function loadConfigs() {
      try {
        const contentRes = await fetch('/api/content', { cache: 'no-cache' });
        if (active && contentRes.ok) {
          const data = (await contentRes.json()) as {
            character?: Partial<CharacterConfig>;
          };
          if (data.character) {
            setCharacter({ ...DEFAULT_CHARACTER, ...data.character });
          }
          return;
        }
      } catch {
        // Fall through to static JSON file
      }

      try {
        const charRes = await fetch('/character.json', { cache: 'no-cache' });
        if (active && charRes.ok) {
          const parsedChar = (await charRes.json()) as CharacterConfig;
          setCharacter({ ...DEFAULT_CHARACTER, ...parsedChar });
        }
      } catch {
        // Retain safe defaults
      }
    }
    void loadConfigs();
    return () => {
      active = false;
    };
  }, []);

  // Zero-rerender audio-reactive CSS custom property telemetry loop (--voice-energy, --band-1..5)
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const el = rootRef.current;
      if (el) {
        const frame = lipSync.sampleLipSync();
        el.style.setProperty('--voice-energy', frame.energy.toFixed(3));
        el.style.setProperty('--band-1', frame.bands[0].toFixed(3));
        el.style.setProperty('--band-2', frame.bands[1].toFixed(3));
        el.style.setProperty('--band-3', frame.bands[2].toFixed(3));
        el.style.setProperty('--band-4', frame.bands[3].toFixed(3));
        el.style.setProperty('--band-5', frame.bands[4].toFixed(3));
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [lipSync]);

  const cancelInFlightChat = useCallback(() => {
    if (chatAbortRef.current) {
      try {
        chatAbortRef.current.abort();
      } catch {
        // Ignore
      }
      chatAbortRef.current = null;
    }
  }, []);

  const triggerGreetingBoost = useCallback((durationMs = 2400) => {
    setIsGreetingBoost(true);
    window.setTimeout(() => setIsGreetingBoost(false), durationMs);
  }, []);

  const sendMessageToLuna = useCallback(
    async (message: string): Promise<boolean> => {
      const trimmed = message.trim();
      if (!trimmed) return false;

      const requestedAction = detectPersianActionIntent(trimmed);
      if (requestedAction) {
        setActionCommand((prev) => ({ action: requestedAction, token: (prev?.token ?? 0) + 1 }));
        setActiveAction(requestedAction);
      }

      cancelInFlightChat();
      speech.interruptSpeech();

      const controller = new AbortController();
      chatAbortRef.current = controller;
      setIsThinking(true);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            message: trimmed,
            history: history.slice(-6),
          }),
        });

        const data = (await res.json()) as ChatResponseBody;
        if (controller.signal.aborted) return false;

        const reply = data.reply || character.fallbackReply;
        setHistory((prev) => [
          ...prev.slice(-10),
          { role: 'user', content: trimmed },
          { role: 'assistant', content: reply },
        ]);
        setSuggestions(Array.isArray(data.suggestions) ? data.suggestions.slice(0, 2) : []);
        setIsThinking(false);

        // Unified Gemini Live Brain+Voice path: play inline WAV directly with zero extra TTS latency
        if (data.audioBase64) {
          const wavBuffer = decodeBase64ToArrayBuffer(data.audioBase64);
          if (wavBuffer && wavBuffer.byteLength > 44) {
            return await speech.speakAudioBuffer(reply, wavBuffer, data.audioDsp);
          }
        }

        return await speech.speak(reply);
      } catch {
        if (controller.signal.aborted) return false;
        setIsThinking(false);
        return await speech.speak(character.fallbackReply);
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null;
        }
      }
    },
    [cancelInFlightChat, character.fallbackReply, history, speech],
  );

  // Voice Input Hook (Web Audio VAD + Anti-Echo Lock)
  const voice = useVoiceInput({
    sttConfig: character.stt,
    isLunaSpeaking: speech.isSpeaking,
    isThinking,
    onInterruptBeforeListen: () => {
      cancelInFlightChat();
      speech.interruptSpeech();
    },
    onTranscript: (transcript) => {
      void sendMessageToLuna(transcript);
    },
  });

  // 1. Audio-Unlock Spatial Welcome Curtain Handler
  const handleStartConversation = useCallback(async () => {
    setShowWelcomeCurtain(false);
    await lipSync.unlockAudio();
    triggerGreetingBoost(3200);
    setActiveGlanceToken((n) => n + 1);
    void speech.speak(character.greeting);
  }, [character.greeting, lipSync, speech, triggerGreetingBoost]);

  // 2. Interactive Cat-Ear / Head Touch Easter Egg
  const handleHeadTouch = useCallback(() => {
    cancelInFlightChat();
    const lines =
      character.headTouchLines && character.headTouchLines.length > 0
        ? character.headTouchLines
        : ['حواست باشه گوش‌هام خیلی حساسن! چطور می‌تونم کمکت کنم؟'];
    const line = lines[headTouchIndexRef.current % lines.length];
    headTouchIndexRef.current += 1;
    triggerGreetingBoost(2200);
    void speech.speak(line, { rememberForReplay: false });
  }, [cancelInFlightChat, character.headTouchLines, speech, triggerGreetingBoost]);

  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      lipSync.setMuted(next);
      return next;
    });
  }, [lipSync]);

  const handleReplay = useCallback(() => {
    if (!speech.lastSpokenText) return;
    void speech.speak(speech.lastSpokenText);
  }, [speech]);

  const handleStopSpeaking = useCallback(() => {
    cancelInFlightChat();
    speech.interruptSpeech();
  }, [cancelInFlightChat, speech]);

  const handleTriggerAction = useCallback((action: AvatarAction) => {
    setActionCommand((prev) => ({ action, token: (prev?.token ?? 0) + 1 }));
    setActiveAction(action);
    if (actionHighlightTimerRef.current !== null) {
      window.clearTimeout(actionHighlightTimerRef.current);
    }
    const highlightMs: Record<AvatarAction, number> = {
      walk: 3800,
      dance: 6400,
      wave: 3200,
      spin: 2200,
      bow: 3000,
      jump: 2400,
      catpose: 4200,
      stretch: 4400,
    };
    actionHighlightTimerRef.current = window.setTimeout(() => {
      setActiveAction(null);
    }, highlightMs[action]);
  }, []);

  useEffect(() => {
    return () => {
      if (actionHighlightTimerRef.current !== null) {
        window.clearTimeout(actionHighlightTimerRef.current);
      }
    };
  }, []);

  const presenterStatus: PresenterStatus = isThinking
    ? 'thinking'
    : speech.isSpeaking
      ? 'speaking'
      : 'ready';

  return (
    <div
      ref={rootRef}
      data-status={presenterStatus}
      data-avatar-status={avatarStatus}
      data-theme={theme}
      style={{ '--item-accent': AUTUMN_ACCENT } as React.CSSProperties}
      className="relative h-dvh w-screen overflow-hidden select-none bg-[#fff5eb] dark:bg-[#130a07] text-stone-900 dark:text-orange-50 transition-colors duration-300"
    >
      {/* Full-Viewport Autumn Orange 3D Stage with Falling Leaves & Soft Drizzle */}
      <Scene3D
        cameraMode={cameraMode}
        theme={theme}
        accentColor={AUTUMN_ACCENT}
        activeGlanceToken={activeGlanceToken}
        isGreetingBoost={isGreetingBoost}
        isSpeaking={speech.isSpeaking}
        isThinking={isThinking}
        autonomousMode={isAutonomousMode}
        actionCommand={actionCommand}
        sampleLipSync={lipSync.sampleLipSync}
        onHeadTouch={handleHeadTouch}
        onAvatarStatusChange={setAvatarStatus}
        onLiveStatusChange={setAgentLiveStatus}
      />

      {/* Soft Theme-Reactive Autumn Edge Vignette */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1] transition-opacity duration-500"
        style={{
          background:
            theme === 'light'
              ? 'radial-gradient(circle at 50% 42%, transparent 45%, rgba(234, 88, 12, 0.12) 100%)'
              : 'radial-gradient(circle at 50% 42%, transparent 38%, rgba(12, 5, 3, 0.56) 100%)',
        }}
      />

      {/* Clean Persian Glass Status Badge when avatar.vrm is not yet in public/ */}
      <AnimatePresence>
        {avatarStatus === 'missing' && (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.28, ease: SILK_EASE }}
            className="pointer-events-none fixed inset-0 z-10 flex items-start pt-36 md:pt-0 md:items-center justify-center md:pb-20 px-4"
            data-testid="avatar-missing-badge"
          >
            <LiquidGlassPanel className="rounded-2xl px-5 py-3.5 max-w-md">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl neon-hardware-housing text-orange-600 dark:text-orange-400">
                  <Box size={18} strokeWidth={1.65} />
                </div>
                <p className="text-xs sm:text-sm text-stone-800 dark:text-orange-100 leading-relaxed">
                  در انتظار قرار دادن فایل avatar.vrm در پوشه public
                </p>
              </div>
            </LiquidGlassPanel>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top Floating Telemetry Bar with Light/Dark Switcher */}
      <TopTelemetryBar
        displayNameFa={character.displayNameFa}
        subtitle={character.subtitle}
        status={presenterStatus}
        cameraMode={cameraMode}
        theme={theme}
        isMuted={isMuted}
        canReplay={Boolean(speech.lastSpokenText)}
        onToggleCamera={() =>
          setCameraMode((prev) => (prev === 'portrait' ? 'upper-body' : 'portrait'))
        }
        onToggleTheme={handleToggleTheme}
        onReplay={handleReplay}
        onToggleMute={handleToggleMute}
      />

      {/* Smart Left Stage Action Capsule (Autonomous Planner + 8 Animations) */}
      <StageActionBar
        activeAction={activeAction}
        isAutonomousMode={isAutonomousMode}
        liveStatus={agentLiveStatus}
        onToggleAutonomous={handleToggleAutonomous}
        onTriggerAction={handleTriggerAction}
      />

      {/* Synchronized Persian Subtitle Capsule */}
      <CaptionOverlay
        text={speech.currentCaption}
        isSpeaking={speech.isSpeaking}
        hasSuggestions={suggestions.length > 0}
      />

      {/* Bottom Spatial Command Dock (Pure GitHub Knowledge Q&A) */}
      <ChatDock
        suggestions={suggestions}
        isThinking={isThinking}
        isSpeaking={speech.isSpeaking}
        isListening={voice.isListening}
        isTranscribing={voice.isTranscribing}
        isContinuousMode={voice.isContinuousMode}
        micLevel={voice.micLevel}
        voiceError={voice.voiceError}
        onSubmitMessage={(msg) => void sendMessageToLuna(msg)}
        onStopSpeaking={handleStopSpeaking}
        onToggleMic={voice.toggleMic}
        onToggleContinuous={voice.toggleContinuousMode}
        onDismissVoiceError={voice.clearVoiceError}
      />

      {/* Audio-Unlock Spatial Welcome Curtain */}
      <AnimatePresence>
        {showWelcomeCurtain && (
          <motion.div
            key="welcome-curtain"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, filter: 'blur(8px)' }}
            transition={{ duration: 0.35, ease: SILK_EASE }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#fff5eb]/55 dark:bg-black/60 backdrop-blur-xl px-4"
            data-testid="welcome-curtain"
          >
            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.97 }}
              transition={SPATIAL_SPRING}
              className="w-full max-w-md"
            >
              <LiquidGlassPanel elevated className="rounded-[28px] p-6 sm:p-7 text-center">
                <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl neon-hardware-housing text-orange-600 dark:text-orange-400">
                  <AudioLines size={22} strokeWidth={1.75} />
                </div>

                <h1 className="text-2xl font-bold text-stone-900 dark:text-orange-50 tracking-tight mb-1">
                  {character.displayNameFa}
                </h1>
                <p className="text-xs sm:text-sm text-stone-600 dark:text-orange-200/75 leading-relaxed mb-4">
                  {character.subtitle}
                </p>

                {/* Quranic Verse & Persian Translation on Seeking Knowledge & Research */}
                <div
                  className="mb-5 rounded-2xl bg-orange-50/85 dark:bg-orange-950/35 border border-orange-500/20 dark:border-orange-300/15 px-4 py-3.5 text-center"
                  data-testid="welcome-verse"
                >
                  <p className="text-base sm:text-lg font-semibold text-orange-700 dark:text-orange-300 leading-8 mb-1">
                    «وَقُل رَّبِّ زِدْنِي عِلْمًا»
                  </p>
                  <p className="text-xs sm:text-[13px] font-medium text-stone-800 dark:text-orange-100 leading-6">
                    «و بگو: پروردگارا، دانش مرا بیفزا.»
                  </p>
                  <p className="mt-1 text-[11px] text-orange-700/80 dark:text-orange-300/75">
                    سوره مبارکه طه، آیه ۱۱۴
                  </p>
                  <p className="mt-2.5 pt-2.5 border-t border-orange-500/15 dark:border-orange-300/12 text-xs text-stone-700 dark:text-orange-100/85 leading-6">
                    سلام! من <span className="font-semibold text-stone-900 dark:text-white">{character.displayNameFa}</span> هستم؛ همراه شما در مسیر پژوهش، جست‌وجوی حقیقت و کشف دانش.
                  </p>
                </div>

                <motion.button
                  type="button"
                  onClick={() => void handleStartConversation()}
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.97 }}
                  transition={TACTILE_TAP}
                  className="specular-cta w-full flex items-center justify-center gap-2.5 rounded-2xl px-5 py-3.5 text-sm font-semibold text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400/70"
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full bg-amber-200 shadow-[0_0_8px_rgba(255,255,255,0.85)]"
                  />
                  <span>شروع گفتگو با {character.displayNameFa}</span>
                </motion.button>
              </LiquidGlassPanel>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
