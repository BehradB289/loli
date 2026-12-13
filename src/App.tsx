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
  ShowcaseItem,
} from './types/presenter';
import { detectPersianActionIntent } from './lib/autonomousAgent';
import { SILK_EASE, SPATIAL_SPRING, TACTILE_TAP } from './lib/motion';
import { useLipSync } from './hooks/useLipSync';
import { useSpeechQueue } from './hooks/useSpeechQueue';
import { useVoiceInput } from './hooks/useVoiceInput';
import { Scene3D } from './components/Scene3D';
import type { ActionCommand } from './components/AvatarHead';
import { TopTelemetryBar } from './components/TopTelemetryBar';
import { StageActionBar } from './components/StageActionBar';
import { ShowcaseCard } from './components/ShowcaseCard';
import { CaptionOverlay } from './components/CaptionOverlay';
import { ChatDock } from './components/ChatDock';
import { LiquidGlassPanel } from './components/ui/LiquidGlassPanel';

const DEFAULT_CHARACTER: CharacterConfig = {
  characterName: 'Luna',
  displayNameFa: 'لونا',
  subtitle: 'مجری و راهنمای هوشمند سه‌بعدی',
  presetId: 'gemini-kawaii-light',
  ttsEngine: 'gemini',
  voiceName: 'Leda',
  speakingRate: 1.03,
  voiceDirectorPrompt:
    'Speak with a light, youthful, crystal-clear anime protagonist voice in fluent natural Persian.',
  audioDsp: {
    lowShelfWarmthHz: 220,
    warmthDb: 0.5,
    clarityPeakingHz: 2800,
    clarityQ: 1.2,
    clarityGainDb: 1.5,
    highShelfAirHz: 7500,
    airDb: 2.5,
  },
  greeting:
    'سلام! خیلی خوش اومدی. من لونا هستم. روی هر کدوم از بخش‌ها کلیک کن تا برات معرفی کنم، یا هر سؤالی داری ازم بپرس.',
  headTouchLines: ['حواست باشه گوش‌هام خیلی حساسن! چطور می‌تونم کمکت کنم؟'],
  fallbackReply: 'الان ارتباطم با سرور اطلاعات قطع شد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
  noKnowledgeReply:
    'توی اطلاعات فعلی من مورد دقیقی درباره این سؤال ثبت نشده، اما می‌تونم بخش‌های ویترین رو کامل برات توضیح بدم.',
  temperature: 0.45,
  maxTokens: 320,
  systemPrompt: '',
};

const DEFAULT_ITEMS: ShowcaseItem[] = [
  {
    id: 'item-1',
    badge: 'معرفی اول',
    title: 'هوش مصنوعی ابری پرسرعت',
    summary: 'پاسخ‌گویی هوشمند در لبه شبکه با امنیت کامل کلیدها و کمترین تأخیر ممکن برای کاربران.',
    highlights: [
      'اجرای بدون سرور روی شبکه جهانی کلادفلر',
      'حفاظت کامل از کلیدهای دسترسی در سمت سرور',
      'اتصال مستقیم به مدل‌های زبانی پیشرفته',
    ],
    accentColor: '#fb7185',
    cameraYaw: 0.24,
    autoPrompt: 'این آیتم اول یعنی هوش مصنوعی ابری پرسرعت رو به زبان ساده و جذاب برای بازدیدکننده معرفی کن.',
  },
];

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
  const autoTourActiveRef = useRef(false);
  const headTouchIndexRef = useRef(0);

  const [character, setCharacter] = useState<CharacterConfig>(DEFAULT_CHARACTER);
  const [items, setItems] = useState<ShowcaseItem[]>(DEFAULT_ITEMS);
  const [activeIndex, setActiveIndex] = useState(0);
  const [cameraMode, setCameraMode] = useState<CameraMode>('upper-body');
  const [isMuted, setIsMuted] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isGreetingBoost, setIsGreetingBoost] = useState(false);
  const [activeGlanceToken, setActiveGlanceToken] = useState(0);
  const [avatarStatus, setAvatarStatus] = useState<AvatarLoadStatus>('probing');
  const [isAutoTourActive, setIsAutoTourActive] = useState(false);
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
  const [isShowcaseOpen, setIsShowcaseOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('luna_showcase_open');
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch {
      // Ignore private-mode storage errors
    }
    return true;
  });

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

  const handleToggleShowcase = useCallback(() => {
    setIsShowcaseOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('luna_showcase_open', next ? '1' : '0');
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

  const activeItem = items[activeIndex] ?? items[0] ?? DEFAULT_ITEMS[0];

  const lipSync = useLipSync(isMuted);
  const speech = useSpeechQueue(lipSync, character);

  // Load character & showcase items from /api/content (live GitHub sync if enabled, or bundled static assets)
  useEffect(() => {
    let active = true;
    async function loadConfigs() {
      try {
        const contentRes = await fetch('/api/content', { cache: 'no-cache' });
        if (active && contentRes.ok) {
          const data = (await contentRes.json()) as {
            character?: Partial<CharacterConfig>;
            items?: ShowcaseItem[];
          };
          if (data.character) {
            setCharacter({ ...DEFAULT_CHARACTER, ...data.character });
          }
          if (Array.isArray(data.items) && data.items.length > 0) {
            setItems(data.items);
          }
          return;
        }
      } catch {
        // Fall through to static JSON files
      }

      try {
        const [charRes, itemsRes] = await Promise.all([
          fetch('/character.json', { cache: 'no-cache' }),
          fetch('/items.json', { cache: 'no-cache' }),
        ]);
        if (active && charRes.ok) {
          const parsedChar = (await charRes.json()) as CharacterConfig;
          setCharacter({ ...DEFAULT_CHARACTER, ...parsedChar });
        }
        if (active && itemsRes.ok) {
          const parsedItems = (await itemsRes.json()) as ShowcaseItem[];
          if (Array.isArray(parsedItems) && parsedItems.length > 0) {
            setItems(parsedItems);
          }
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

  const stopAutoTour = useCallback(() => {
    if (autoTourActiveRef.current) {
      autoTourActiveRef.current = false;
      setIsAutoTourActive(false);
    }
  }, []);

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
    async (
      message: string,
      options?: {
        targetItem?: ShowcaseItem;
        keepAutoTour?: boolean;
      },
    ): Promise<boolean> => {
      const trimmed = message.trim();
      if (!trimmed) return false;

      const requestedAction = detectPersianActionIntent(trimmed);
      if (requestedAction) {
        setActionCommand((prev) => ({ action: requestedAction, token: (prev?.token ?? 0) + 1 }));
        setActiveAction(requestedAction);
      }

      if (!options?.keepAutoTour) {
        stopAutoTour();
      }

      cancelInFlightChat();
      speech.interruptSpeech();

      const itemContext = options?.targetItem ?? activeItem;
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
            activeItemId: itemContext?.id,
            activeItemTitle: itemContext?.title,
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

        // Unified Gemini Live Brain+Voice path: play inline WAV directly with 0 extra TTS latency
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
    [activeItem, cancelInFlightChat, character.fallbackReply, history, speech, stopAutoTour],
  );

  // Voice Input Hook (g35-lite-instant + Web Audio VAD + Anti-Echo Lock)
  const voice = useVoiceInput({
    sttConfig: character.stt,
    isLunaSpeaking: speech.isSpeaking,
    isThinking,
    onInterruptBeforeListen: () => {
      stopAutoTour();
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

  // 2. Showcase Item Navigation & Introduction
  const handleSelectItemIndex = useCallback(
    (nextIndex: number) => {
      stopAutoTour();
      const bounded = ((nextIndex % items.length) + items.length) % items.length;
      setActiveIndex(bounded);
      setActiveGlanceToken((n) => n + 1);
    },
    [items.length, stopAutoTour],
  );

  const handleSelectTopic = useCallback(
    (item: ShowcaseItem) => {
      const idx = items.findIndex((i) => i.id === item.id);
      if (idx >= 0) {
        handleSelectItemIndex(idx);
      }
    },
    [handleSelectItemIndex, items],
  );

  const handleIntroduceItem = useCallback(
    (item: ShowcaseItem) => {
      stopAutoTour();
      triggerGreetingBoost(2400);
      setActiveGlanceToken((n) => n + 1);
      void sendMessageToLuna(item.autoPrompt, { targetItem: item });
    },
    [sendMessageToLuna, stopAutoTour, triggerGreetingBoost],
  );

  // 3. Guided Auto-Tour Mode (معرفی کامل بخش‌ها)
  const handleToggleAutoTour = useCallback(async () => {
    if (autoTourActiveRef.current) {
      stopAutoTour();
      cancelInFlightChat();
      speech.interruptSpeech();
      return;
    }

    autoTourActiveRef.current = true;
    setIsAutoTourActive(true);
    await lipSync.unlockAudio();

    for (let i = 0; i < items.length; i++) {
      if (!autoTourActiveRef.current) break;
      const target = items[i];
      setActiveIndex(i);
      setActiveGlanceToken((n) => n + 1);
      triggerGreetingBoost(2000);

      const completed = await sendMessageToLuna(target.autoPrompt, {
        targetItem: target,
        keepAutoTour: true,
      });

      if (!completed || !autoTourActiveRef.current) break;

      await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
    }

    autoTourActiveRef.current = false;
    setIsAutoTourActive(false);
  }, [cancelInFlightChat, items, lipSync, sendMessageToLuna, speech, stopAutoTour, triggerGreetingBoost]);

  // 4. Interactive Cat-Ear / Head Touch Easter Egg
  const handleHeadTouch = useCallback(() => {
    stopAutoTour();
    cancelInFlightChat();
    const lines =
      character.headTouchLines && character.headTouchLines.length > 0
        ? character.headTouchLines
        : ['حواست باشه گوش‌هام خیلی حساسن! چطور می‌تونم کمکت کنم؟'];
    const line = lines[headTouchIndexRef.current % lines.length];
    headTouchIndexRef.current += 1;
    triggerGreetingBoost(2200);
    void speech.speak(line, { rememberForReplay: false });
  }, [cancelInFlightChat, character.headTouchLines, speech, stopAutoTour, triggerGreetingBoost]);

  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      lipSync.setMuted(next);
      return next;
    });
  }, [lipSync]);

  const handleReplay = useCallback(() => {
    if (!speech.lastSpokenText) return;
    stopAutoTour();
    void speech.speak(speech.lastSpokenText);
  }, [speech, stopAutoTour]);

  const handleStopSpeaking = useCallback(() => {
    stopAutoTour();
    cancelInFlightChat();
    speech.interruptSpeech();
  }, [cancelInFlightChat, speech, stopAutoTour]);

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
      style={{ '--item-accent': activeItem.accentColor } as React.CSSProperties}
      className="relative h-dvh w-screen overflow-hidden select-none bg-[#120e17] text-zinc-100"
    >
      {/* Full-Viewport Cozy Twilight 3D Cat-Girl VRM Stage */}
      <Scene3D
        cameraMode={cameraMode}
        accentColor={activeItem.accentColor}
        activeGlanceToken={activeGlanceToken}
        activeCameraYaw={activeItem.cameraYaw}
        isGreetingBoost={isGreetingBoost}
        isSpeaking={speech.isSpeaking}
        isThinking={isThinking}
        autonomousMode={isAutonomousMode}
        isShowcaseOpen={isShowcaseOpen}
        actionCommand={actionCommand}
        sampleLipSync={lipSync.sampleLipSync}
        onHeadTouch={handleHeadTouch}
        onAvatarStatusChange={setAvatarStatus}
        onLiveStatusChange={setAgentLiveStatus}
      />

      {/* Ambient Warm Twilight Vignette */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1]"
        style={{
          background:
            'radial-gradient(circle at 44% 44%, transparent 38%, rgba(12, 8, 16, 0.48) 100%)',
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
            className={[
              'pointer-events-none fixed inset-0 z-10 flex items-start pt-36 md:pt-0 md:items-center justify-center md:pb-20 px-4 transition-all duration-300',
              isShowcaseOpen ? 'md:pr-[380px]' : 'md:pr-0',
            ].join(' ')}
            data-testid="avatar-missing-badge"
          >
            <LiquidGlassPanel className="rounded-2xl px-5 py-3.5 max-w-md">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl neon-hardware-housing text-amber-400">
                  <Box size={18} strokeWidth={1.65} />
                </div>
                <p className="text-xs sm:text-sm text-zinc-200 leading-relaxed">
                  در انتظار قرار دادن فایل avatar.vrm در پوشه public
                </p>
              </div>
            </LiquidGlassPanel>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top Floating Telemetry Bar */}
      <TopTelemetryBar
        displayNameFa={character.displayNameFa}
        subtitle={character.subtitle}
        status={presenterStatus}
        cameraMode={cameraMode}
        isMuted={isMuted}
        canReplay={Boolean(speech.lastSpokenText)}
        onToggleCamera={() =>
          setCameraMode((prev) => (prev === 'portrait' ? 'upper-body' : 'portrait'))
        }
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

      {/* Right Floating Refractive Showcase Card (Collapsible) */}
      <ShowcaseCard
        item={activeItem}
        index={activeIndex}
        total={items.length}
        isOpen={isShowcaseOpen}
        isAutoTourActive={isAutoTourActive}
        isSpeaking={speech.isSpeaking}
        hasSuggestions={suggestions.length > 0}
        onToggleOpen={handleToggleShowcase}
        onPrev={() => handleSelectItemIndex(activeIndex - 1)}
        onNext={() => handleSelectItemIndex(activeIndex + 1)}
        onIntroduce={handleIntroduceItem}
        onToggleAutoTour={() => void handleToggleAutoTour()}
      />

      {/* Synchronized Persian Subtitle Capsule */}
      <CaptionOverlay
        text={speech.currentCaption}
        isSpeaking={speech.isSpeaking}
        hasSuggestions={suggestions.length > 0}
        isShowcaseOpen={isShowcaseOpen}
      />

      {/* Bottom Spatial Command Dock */}
      <ChatDock
        items={items}
        activeItemId={activeItem.id}
        suggestions={suggestions}
        isThinking={isThinking}
        isSpeaking={speech.isSpeaking}
        isListening={voice.isListening}
        isTranscribing={voice.isTranscribing}
        isContinuousMode={voice.isContinuousMode}
        micLevel={voice.micLevel}
        voiceError={voice.voiceError}
        onSelectTopic={handleSelectTopic}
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-2xl px-4"
            data-testid="welcome-curtain"
          >
            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.97 }}
              transition={SPATIAL_SPRING}
              className="w-full max-w-sm"
            >
              <LiquidGlassPanel elevated className="rounded-[28px] p-7 text-center">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl neon-hardware-housing text-amber-400">
                  <AudioLines
                    size={22}
                    strokeWidth={1.7}
                    className="[filter:drop-shadow(0_0_10px_rgba(245,158,11,0.6))]"
                  />
                </div>

                <h1 className="text-2xl font-bold text-white tracking-tight mb-1.5">
                  {character.displayNameFa}
                </h1>
                <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed mb-6">
                  {character.subtitle}
                </p>

                <motion.button
                  type="button"
                  onClick={() => void handleStartConversation()}
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.97 }}
                  transition={TACTILE_TAP}
                  className="specular-cta w-full flex items-center justify-center gap-2.5 rounded-2xl px-5 py-3.5 text-sm font-semibold text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_10px_#f59e0b]"
                  />
                  <span>شروع گفتگو با لونا</span>
                </motion.button>
              </LiquidGlassPanel>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
