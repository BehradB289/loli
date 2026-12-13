import React, { useCallback, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useSpring } from 'motion/react';
import {
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  ListVideo,
  PanelRightClose,
  PanelRightOpen,
  Square,
} from 'lucide-react';
import type { ShowcaseItem } from '../types/presenter';
import { SILK_EASE, SPATIAL_SPRING, TACTILE_TAP } from '../lib/motion';
import { getSafeHref, toPersianDigits } from '../lib/persianText';
import { useMagnetic } from '../hooks/useMagnetic';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface ShowcaseCardProps {
  item: ShowcaseItem;
  index: number;
  total: number;
  isOpen: boolean;
  isAutoTourActive: boolean;
  isSpeaking: boolean;
  hasSuggestions?: boolean;
  onToggleOpen: () => void;
  onPrev: () => void;
  onNext: () => void;
  onIntroduce: (item: ShowcaseItem) => void;
  onToggleAutoTour: () => void;
}

export function ShowcaseCard({
  item,
  index,
  total,
  isOpen,
  isAutoTourActive,
  isSpeaking,
  hasSuggestions = false,
  onToggleOpen,
  onPrev,
  onNext,
  onIntroduce,
  onToggleAutoTour,
}: ShowcaseCardProps) {
  const [imageBroken, setImageBroken] = useState(false);

  // Motion Skill 3: 3D Optical Perspective Card Tilt (±2.5deg damped)
  const rawRotateX = useMotionValue(0);
  const rawRotateY = useMotionValue(0);
  const rotateX = useSpring(rawRotateX, { stiffness: 220, damping: 26, mass: 0.6 });
  const rotateY = useSpring(rawRotateY, { stiffness: 220, damping: 26, mass: 0.6 });

  const ctaMagnetic = useMagnetic(0.18, 32);

  const handleCardPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      rawRotateY.set(nx * 5); // ±2.5deg
      rawRotateX.set(-ny * 5); // ±2.5deg
    },
    [rawRotateX, rawRotateY],
  );

  const handleCardPointerLeave = useCallback(() => {
    rawRotateX.set(0);
    rawRotateY.set(0);
  }, [rawRotateX, rawRotateY]);

  const safeImageUrl = !imageBroken ? getSafeHref(item.imageUrl) : null;
  const safeActionUrl = getSafeHref(item.actionUrl);

  return (
    <aside
      aria-label="کارت معرفی ویترین"
      className={[
        'pointer-events-none fixed z-20 md:bottom-auto md:right-6 md:top-1/2 md:-translate-y-1/2 transition-all duration-300',
        isOpen
          ? 'inset-x-3 md:inset-x-auto md:w-[365px] max-w-[94vw] mx-auto md:mx-0'
          : 'right-3 left-auto w-auto',
        hasSuggestions ? 'bottom-[178px]' : 'bottom-[138px]',
      ].join(' ')}
      style={{ perspective: 1200 }}
    >
      <AnimatePresence mode="wait" initial={false}>
        {!isOpen ? (
          <motion.div
            key="showcase-collapsed"
            initial={{ opacity: 0, x: 20, scale: 0.92 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 16, scale: 0.92 }}
            transition={SPATIAL_SPRING}
            className="pointer-events-auto"
          >
            <motion.button
              type="button"
              onClick={onToggleOpen}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              transition={TACTILE_TAP}
              aria-expanded={false}
              aria-label="باز کردن کادر معرفی"
              data-testid="showcase-expand-btn"
              className="group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60 rounded-full"
            >
              <LiquidGlassPanel
                elevated
                className="rounded-full pl-2 pr-3.5 py-1.5"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{
                      backgroundColor: item.accentColor,
                      boxShadow: `0 0 10px ${item.accentColor}`,
                    }}
                  />
                  <div className="flex items-center gap-1.5 text-right">
                    <span className="text-xs font-semibold text-zinc-100 whitespace-nowrap">
                      کادر معرفی
                    </span>
                    <span aria-hidden="true" className="text-zinc-600 text-[11px]">
                      /
                    </span>
                    <span className="text-[11px] text-zinc-400 tabular-nums whitespace-nowrap">
                      {toPersianDigits(index + 1)} از {toPersianDigits(total)}
                    </span>
                  </div>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full neon-hardware-housing text-amber-400 group-hover:text-amber-300 transition-colors">
                    <PanelRightOpen size={15} strokeWidth={1.75} className="hidden md:block" />
                    <ChevronUp size={16} strokeWidth={1.75} className="block md:hidden" />
                  </span>
                </div>
              </LiquidGlassPanel>
            </motion.button>
          </motion.div>
        ) : (
          <motion.div
            key="showcase-expanded"
            initial={{ opacity: 0, x: 24, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, scale: 0.96 }}
            transition={SPATIAL_SPRING}
            style={{ rotateX, rotateY, transformStyle: 'preserve-3d' }}
            onPointerMove={handleCardPointerMove}
            onPointerLeave={handleCardPointerLeave}
            className="pointer-events-auto"
          >
            <LiquidGlassPanel
              reactive
              className="rounded-[22px] md:rounded-[26px] p-3.5 md:p-6"
              data-testid="showcase-card"
            >
              {/* Header Row: Category + Persian Counter + RTL Prev/Next & Collapse Controls */}
              <div className="flex items-center justify-between gap-2 mb-2.5 md:mb-4">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{
                      backgroundColor: item.accentColor,
                      boxShadow: `0 0 10px ${item.accentColor}`,
                    }}
                  />
                  <span className="text-xs font-medium text-zinc-200 whitespace-nowrap truncate">
                    {item.badge}
                  </span>
                  <span aria-hidden="true" className="text-zinc-600 text-xs">
                    /
                  </span>
                  <span
                    className="text-xs text-zinc-400 tabular-nums whitespace-nowrap"
                    data-testid="showcase-counter"
                  >
                    {toPersianDigits(index + 1)} از {toPersianDigits(total)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {/* In Persian RTL, Right arrow goes Previous and Left arrow goes Next */}
                  <NeonIconButton
                    icon={<ChevronRight size={17} strokeWidth={1.7} />}
                    label="بخش قبلی"
                    accent="amber"
                    onClick={onPrev}
                  />
                  <NeonIconButton
                    icon={<ChevronLeft size={17} strokeWidth={1.7} />}
                    label="بخش بعدی"
                    accent="amber"
                    onClick={onNext}
                  />
                  <NeonIconButton
                    icon={
                      <>
                        <PanelRightClose size={16} strokeWidth={1.7} className="hidden md:block" />
                        <ChevronDown size={17} strokeWidth={1.7} className="block md:hidden" />
                      </>
                    }
                    label="جمع کردن کادر معرفی"
                    accent="cyan"
                    onClick={onToggleOpen}
                  />
                </div>
              </div>

          {/* Morphing Optical Crossfade Body */}
          <AnimatePresence mode="wait">
            <motion.div
              key={item.id}
              initial={{ opacity: 0, x: 14, filter: 'blur(4px)' }}
              animate={{ opacity: 1, x: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, x: -14, filter: 'blur(4px)' }}
              transition={{ duration: 0.2, ease: SILK_EASE }}
            >
              {/* Optional rounded preview image from public/items.json */}
              {safeImageUrl && (
                <div className="mb-3 overflow-hidden rounded-2xl border border-white/[0.08] bg-black/40 aspect-[16/9]">
                  <img
                    src={safeImageUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    onError={() => setImageBroken(true)}
                    className="h-full w-full object-cover"
                  />
                </div>
              )}

              <h2 className="text-base md:text-xl font-bold text-white tracking-tight leading-snug mb-1 md:mb-1.5">
                {item.title}
              </h2>

              <p className="text-xs md:text-sm leading-relaxed text-zinc-300/90 line-clamp-2 mb-3 md:mb-4">
                {item.summary}
              </p>

              {/* Recessed Tactical Highlight Strips */}
              <ul className="space-y-1.5 md:space-y-2 mb-3 md:mb-5">
                {item.highlights.map((point, idx) => (
                  <motion.li
                    key={`${item.id}-hl-${idx}`}
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{
                      duration: 0.22,
                      delay: 0.055 * idx,
                      ease: SILK_EASE,
                    }}
                    className={[
                      'flex items-center gap-2.5 md:gap-3 rounded-xl bg-black/30 border border-white/[0.06] px-3 md:px-3.5 py-1.5 md:py-2.5',
                      idx >= 2 ? 'hidden md:flex' : '',
                    ].join(' ')}
                  >
                    <span
                      aria-hidden="true"
                      className="w-1 h-3.5 md:h-4 rounded-full shrink-0"
                      style={{
                        backgroundColor: item.accentColor,
                        boxShadow: `0 0 8px ${item.accentColor}`,
                      }}
                    />
                    <span className="text-[11px] md:text-[13px] text-zinc-200/95 leading-snug">
                      {point}
                    </span>
                  </motion.li>
                ))}
              </ul>
            </motion.div>
          </AnimatePresence>

          {/* Primary Specular Action Trigger + Guided Auto-Tour + Optional Link */}
          <div className="flex flex-row md:flex-col gap-2">
            <motion.div
              ref={ctaMagnetic.ref}
              style={ctaMagnetic.style}
              onPointerMove={ctaMagnetic.handlers.onPointerMove}
              onPointerLeave={ctaMagnetic.handlers.onPointerLeave}
              className="flex-1 md:w-full"
            >
              <motion.button
                type="button"
                onClick={() => onIntroduce(item)}
                whileHover={{ scale: 1.015 }}
                whileTap={{ scale: 0.975 }}
                transition={TACTILE_TAP}
                className="specular-cta group w-full flex items-center justify-center gap-2 md:gap-2.5 rounded-xl md:rounded-2xl px-3 md:px-4 py-2.5 md:py-3 text-xs md:text-sm font-semibold text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60"
              >
                <AudioLines
                  size={16}
                  strokeWidth={1.8}
                  style={{
                    color: item.accentColor,
                    filter: `drop-shadow(0 0 8px ${item.accentColor})`,
                  }}
                />
                <span className="whitespace-nowrap">معرفی صوتی این بخش</span>
              </motion.button>
            </motion.div>

            <div className="flex items-center gap-2 md:w-full">
              <motion.button
                type="button"
                onClick={onToggleAutoTour}
                whileHover={{ scale: 1.015 }}
                whileTap={{ scale: 0.975 }}
                transition={TACTILE_TAP}
                aria-pressed={isAutoTourActive}
                className={[
                  'flex-1 flex items-center justify-center gap-1.5 md:gap-2 rounded-xl px-2.5 md:px-3 py-2.5 md:py-2 text-[11px] md:text-xs font-medium transition-colors cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60',
                  isAutoTourActive
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                    : 'bg-black/30 border-white/[0.08] text-zinc-300 hover:text-white hover:border-white/15',
                ].join(' ')}
              >
                {isAutoTourActive ? (
                  <>
                    <Square size={12} strokeWidth={2} className="text-sky-300" />
                    <span className="whitespace-nowrap">
                      {isSpeaking ? 'توقف تور معرفی' : 'در حال اجرای تور...'}
                    </span>
                  </>
                ) : (
                  <>
                    <ListVideo size={14} strokeWidth={1.75} className="text-amber-400/90" />
                    <span className="whitespace-nowrap">معرفی کامل بخش‌ها</span>
                  </>
                )}
              </motion.button>

              {safeActionUrl && (
                <a
                  href={safeActionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-black/30 border border-white/[0.08] px-3 py-2 text-xs font-medium text-zinc-200 hover:text-white hover:border-white/20 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{item.actionLabel || 'مشاهده جزئیات'}</span>
                  <ExternalLink size={13} strokeWidth={1.75} />
                </a>
              )}
            </div>
          </div>
            </LiquidGlassPanel>
          </motion.div>
        )}
      </AnimatePresence>
    </aside>
  );
}
