import React, { useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import {
  ArrowUp,
  Loader2,
  Mic,
  MicOff,
  Radio,
  Square,
  X,
} from 'lucide-react';
import type { ShowcaseItem } from '../types/presenter';
import { SILK_EASE, SPATIAL_SPRING, TACTILE_TAP } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface ChatDockProps {
  items: ShowcaseItem[];
  activeItemId: string;
  suggestions: string[];
  isThinking: boolean;
  isSpeaking: boolean;
  isListening: boolean;
  isTranscribing: boolean;
  isContinuousMode: boolean;
  micLevel: number;
  voiceError: string | null;
  onSelectTopic: (item: ShowcaseItem) => void;
  onSubmitMessage: (text: string) => void;
  onStopSpeaking: () => void;
  onToggleMic: () => void;
  onToggleContinuous: () => void;
  onDismissVoiceError: () => void;
}

export function ChatDock({
  items,
  activeItemId,
  suggestions,
  isThinking,
  isSpeaking,
  isListening,
  isTranscribing,
  isContinuousMode,
  micLevel,
  voiceError,
  onSelectTopic,
  onSubmitMessage,
  onStopSpeaking,
  onToggleMic,
  onToggleContinuous,
  onDismissVoiceError,
}: ChatDockProps) {
  const [inputValue, setInputValue] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed || isThinking) return;
    setInputValue('');
    onSubmitMessage(trimmed);
  };

  const voiceStatusHint = isTranscribing
    ? 'در حال تبدیل صدا...'
    : isListening
      ? 'در حال گوش دادن...'
      : isContinuousMode && (isSpeaking || isThinking)
        ? 'منتظر پایان صحبت لونا...'
        : null;

  return (
    <motion.div
      initial={{ y: 24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ ...SPATIAL_SPRING, delay: 0.4 }}
      className="pointer-events-none fixed bottom-3 md:bottom-5 inset-x-0 z-30 flex justify-center px-3 md:px-4"
    >
      <div className="pointer-events-auto w-full max-w-2xl flex flex-col gap-2">
        {/* Non-intrusive dismissible Persian error bar for microphone / STT feedback */}
        <AnimatePresence>
          {voiceError && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.18, ease: SILK_EASE }}
              className="flex items-center justify-between gap-2 rounded-xl bg-rose-950/75 border border-rose-400/30 px-3.5 py-2 text-xs text-rose-100 backdrop-blur-xl"
              role="alert"
            >
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={onDismissVoiceError}
                aria-label="بستن پیام خطا"
                className="p-1 text-rose-200 hover:text-white cursor-pointer"
              >
                <X size={14} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Dynamic Follow-Up Question Chips (from single-call /api/chat JSON) */}
        <AnimatePresence>
          {suggestions.length > 0 && !isThinking && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.2, ease: SILK_EASE }}
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar px-0.5"
              data-testid="followup-chips"
            >
              {suggestions.slice(0, 2).map((chip, idx) => (
                <motion.button
                  key={`${chip}-${idx}`}
                  type="button"
                  onClick={() => onSubmitMessage(chip)}
                  whileHover={{ scale: 1.015 }}
                  whileTap={{ scale: 0.97 }}
                  transition={TACTILE_TAP}
                  className="shrink-0 rounded-full bg-black/45 hover:bg-zinc-900/75 border border-white/[0.11] hover:border-amber-400/35 px-3 py-1.5 text-[11px] md:text-xs text-zinc-200 hover:text-white backdrop-blur-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  {chip}
                </motion.button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quick Topic Selector Pills with shared-layout active indicator */}
        <LayoutGroup id="topic-selector-group">
          <div className="flex items-center justify-between gap-2">
            <nav
              aria-label="موضوعات ویترین"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5"
            >
              {items.map((item) => {
                const isActive = item.id === activeItemId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTopic(item)}
                    aria-current={isActive ? 'true' : undefined}
                    className={[
                      'relative shrink-0 rounded-full px-3 py-1.5 text-[11px] md:text-xs font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60',
                      isActive ? 'text-white' : 'text-zinc-400 hover:text-zinc-200',
                    ].join(' ')}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="active-topic-pill"
                        transition={SPATIAL_SPRING}
                        className="absolute inset-0 rounded-full bg-white/[0.12] border border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: item.accentColor,
                          opacity: isActive ? 1 : 0.45,
                        }}
                      />
                      {item.title}
                    </span>
                  </button>
                );
              })}
            </nav>

            {voiceStatusHint && (
              <span className="hidden sm:inline-flex shrink-0 items-center gap-1.5 text-[11px] text-sky-300 whitespace-nowrap px-2">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]"
                />
                {voiceStatusHint}
              </span>
            )}
          </div>
        </LayoutGroup>

        {/* Main Refractive Command Bar */}
        <LiquidGlassPanel elevated className="rounded-[22px] p-1.5">
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5 md:gap-2">
            {/* Voice Mic Button with live audio-reactive halo */}
            <NeonIconButton
              icon={
                isTranscribing ? (
                  <Loader2 size={17} strokeWidth={1.8} className="animate-spin" />
                ) : isListening ? (
                  <MicOff size={17} strokeWidth={1.7} />
                ) : (
                  <Mic size={17} strokeWidth={1.7} />
                )
              }
              label={
                isTranscribing
                  ? 'در حال تبدیل صدا'
                  : isListening
                    ? 'توقف ضبط صدا'
                    : 'ورودی صوتی فارسی'
              }
              accent={isListening ? 'crimson' : 'cyan'}
              active={isListening || isTranscribing}
              magnetic
              haloScale={isListening ? micLevel : 0}
              onClick={onToggleMic}
            />

            {/* Hands-Free Continuous Conversation Mode Toggle */}
            <button
              type="button"
              onClick={onToggleContinuous}
              aria-label="مکالمه دائمی"
              aria-pressed={isContinuousMode}
              title="مکالمه صوتی دائمی و خودکار"
              className={[
                'inline-flex shrink-0 items-center gap-1.5 rounded-[14px] h-10 px-2.5 md:px-3 text-[11px] md:text-xs font-medium transition-colors cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 whitespace-nowrap',
                isContinuousMode
                  ? 'bg-sky-500/15 border-sky-400/45 text-sky-200'
                  : 'neon-hardware-housing text-zinc-400 hover:text-zinc-100 hover:border-sky-400/35',
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className={[
                  'h-1.5 w-1.5 rounded-full shrink-0 transition-all',
                  isContinuousMode
                    ? 'bg-sky-400 shadow-[0_0_10px_#38bdf8]'
                    : 'bg-zinc-600',
                ].join(' ')}
              />
              <Radio size={13} strokeWidth={1.75} className="hidden sm:inline" />
              <span className="hidden sm:inline">مکالمه دائمی</span>
              <span className="sm:hidden">دائمی</span>
            </button>

            {/* Borderless Transparent Persian Input */}
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder="سؤالت رو بپرس یا موضوعی رو انتخاب کن..."
              aria-label="سؤال خود را از لونا بپرسید"
              disabled={isThinking}
              className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm text-white placeholder:text-zinc-500 px-2 md:px-3 py-2 focus:outline-none disabled:opacity-60"
            />

            {/* Magnetic Send / Stop Hardware Trigger */}
            {isSpeaking ? (
              <NeonIconButton
                icon={<Square size={15} strokeWidth={2} />}
                label="توقف صحبت"
                accent="amber"
                active
                magnetic
                onClick={onStopSpeaking}
              />
            ) : (
              <NeonIconButton
                type="submit"
                icon={
                  isThinking ? (
                    <Loader2 size={17} strokeWidth={1.8} className="animate-spin" />
                  ) : (
                    <ArrowUp size={18} strokeWidth={1.9} />
                  )
                }
                label="ارسال سؤال"
                accent="amber"
                active={inputValue.trim().length > 0}
                disabled={isThinking || inputValue.trim().length === 0}
                magnetic
              />
            )}
          </form>
        </LiquidGlassPanel>
      </div>
    </motion.div>
  );
}
