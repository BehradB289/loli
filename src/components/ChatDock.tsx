import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  Loader2,
  Mic,
  MicOff,
  Radio,
  Square,
  X,
} from 'lucide-react';
import { SILK_EASE, SPATIAL_SPRING, TACTILE_TAP } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface ChatDockProps {
  suggestions: string[];
  isThinking: boolean;
  isSpeaking: boolean;
  isListening: boolean;
  isTranscribing: boolean;
  isContinuousMode: boolean;
  micLevel: number;
  voiceError: string | null;
  onSubmitMessage: (text: string) => void;
  onStopSpeaking: () => void;
  onToggleMic: () => void;
  onToggleContinuous: () => void;
  onDismissVoiceError: () => void;
}

export function ChatDock({
  suggestions,
  isThinking,
  isSpeaking,
  isListening,
  isTranscribing,
  isContinuousMode,
  micLevel,
  voiceError,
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
        ? 'منتظر پایان صحبت اژدرخان...'
        : null;

  return (
    <motion.div
      initial={{ y: 24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ ...SPATIAL_SPRING, delay: 0.36 }}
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
              className="flex items-center justify-between gap-2 rounded-xl bg-rose-50/95 dark:bg-rose-950/85 border border-rose-500/35 px-3.5 py-2 text-xs text-rose-900 dark:text-rose-100 backdrop-blur-xl shadow-sm"
              role="alert"
            >
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={onDismissVoiceError}
                aria-label="بستن پیام خطا"
                className="p-1 text-rose-700 hover:text-rose-950 dark:text-rose-200 dark:hover:text-white cursor-pointer"
              >
                <X size={14} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Follow-up suggestions + subtle voice status hint */}
        <AnimatePresence>
          {(suggestions.length > 0 && !isThinking) || voiceStatusHint ? (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.2, ease: SILK_EASE }}
              className="flex items-center justify-between gap-2 px-0.5"
            >
              <div
                className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
                data-testid="followup-chips"
              >
                {!isThinking &&
                  suggestions.slice(0, 2).map((chip, idx) => (
                    <motion.button
                      key={`${chip}-${idx}`}
                      type="button"
                      onClick={() => onSubmitMessage(chip)}
                      whileHover={{ scale: 1.015 }}
                      whileTap={{ scale: 0.97 }}
                      transition={TACTILE_TAP}
                      className="shrink-0 rounded-full bg-white/80 hover:bg-orange-50/95 dark:bg-[#23120c]/75 dark:hover:bg-[#331a11]/90 border border-orange-600/20 hover:border-orange-500/45 dark:border-orange-300/20 dark:hover:border-orange-400/45 px-3 py-1.5 text-[11px] md:text-xs text-stone-800 hover:text-orange-950 dark:text-orange-100 dark:hover:text-white backdrop-blur-xl transition-colors cursor-pointer whitespace-nowrap shadow-xs"
                    >
                      {chip}
                    </motion.button>
                  ))}
              </div>

              {voiceStatusHint && (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-orange-700 dark:text-orange-300 whitespace-nowrap px-2">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-orange-500 dark:bg-orange-400 shadow-[0_0_8px_rgba(249,115,22,0.75)]"
                  />
                  {voiceStatusHint}
                </span>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>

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
              accent={isListening ? 'crimson' : 'orange'}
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
                'inline-flex shrink-0 items-center gap-1.5 rounded-[14px] h-10 px-2.5 md:px-3 text-[11px] md:text-xs font-medium transition-all cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/60 whitespace-nowrap',
                isContinuousMode
                  ? 'bg-gradient-to-br from-orange-500 to-orange-600 border-orange-400/80 text-white shadow-[0_6px_18px_-4px_rgba(234,88,12,0.52)]'
                  : 'neon-hardware-housing text-stone-700 hover:text-orange-800 dark:text-orange-100/75 dark:hover:text-white hover:border-orange-500/40',
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className={[
                  'h-1.5 w-1.5 rounded-full shrink-0 transition-all',
                  isContinuousMode
                    ? 'bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)]'
                    : 'bg-orange-400/70 dark:bg-orange-300/45',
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
              placeholder="هر سؤالی از اژدرخان داری بپرس..."
              aria-label="سؤال خود را از اژدرخان بپرسید"
              disabled={isThinking}
              className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm text-stone-900 dark:text-orange-50 placeholder:text-stone-500 dark:placeholder:text-orange-200/45 px-2 md:px-3 py-2 focus:outline-none disabled:opacity-60"
            />

            {/* Magnetic Send / Stop Hardware Trigger */}
            {isSpeaking ? (
              <NeonIconButton
                icon={<Square size={15} strokeWidth={2} />}
                label="توقف صحبت"
                accent="crimson"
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
                accent="orange"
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
