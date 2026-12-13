import { AnimatePresence, motion } from 'motion/react';
import { SILK_EASE } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';

interface CaptionOverlayProps {
  text: string;
  isSpeaking: boolean;
  hasSuggestions?: boolean;
  isShowcaseOpen?: boolean;
}

export function CaptionOverlay({
  text,
  isSpeaking,
  hasSuggestions = false,
  isShowcaseOpen = true,
}: CaptionOverlayProps) {
  const visible = text.trim().length > 0;

  return (
    <div
      className={[
        'pointer-events-none fixed z-20 top-[134px] inset-x-3 md:top-auto md:left-6 flex justify-center transition-all duration-300',
        isShowcaseOpen ? 'md:right-[405px]' : 'md:right-6',
        hasSuggestions ? 'md:bottom-[186px]' : 'md:bottom-[142px]',
      ].join(' ')}
    >
      <AnimatePresence mode="wait">
        {visible && (
          <motion.div
            key="caption-capsule"
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.24, ease: SILK_EASE }}
            className="w-full max-w-xl"
            data-testid="caption-overlay"
            aria-live="polite"
          >
            <LiquidGlassPanel reactive className="rounded-2xl px-4 py-2.5 md:px-5 md:py-3">
              <div className="flex items-center gap-3.5">
                {/* 5-Bar Cryo-Cyan Audio Equalizer driven by --band-1..5 CSS vars (zero React re-renders) */}
                <div
                  aria-hidden="true"
                  className="flex items-center gap-[3px] h-5 shrink-0"
                >
                  <span
                    className={`w-[3px] h-full rounded-full origin-center transition-opacity duration-200 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.6)] eq-bar-1 ${
                      isSpeaking ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                  <span
                    className={`w-[3px] h-full rounded-full origin-center transition-opacity duration-200 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.6)] eq-bar-2 ${
                      isSpeaking ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                  <span
                    className={`w-[3px] h-full rounded-full origin-center transition-opacity duration-200 bg-sky-300 shadow-[0_0_8px_rgba(56,189,248,0.75)] eq-bar-3 ${
                      isSpeaking ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                  <span
                    className={`w-[3px] h-full rounded-full origin-center transition-opacity duration-200 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.6)] eq-bar-4 ${
                      isSpeaking ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                  <span
                    className={`w-[3px] h-full rounded-full origin-center transition-opacity duration-200 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.6)] eq-bar-5 ${
                      isSpeaking ? 'opacity-100' : 'opacity-35'
                    }`}
                  />
                </div>

                {/* Synchronized Persian Sentence Text */}
                <div className="min-w-0 flex-1">
                  <AnimatePresence mode="wait">
                    <motion.p
                      key={text}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.18, ease: SILK_EASE }}
                      className="text-xs sm:text-sm md:text-[15px] leading-6 md:leading-7 text-zinc-100 font-normal"
                    >
                      {text}
                    </motion.p>
                  </AnimatePresence>
                </div>
              </div>
            </LiquidGlassPanel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
