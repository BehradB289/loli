import { AnimatePresence, motion } from 'motion/react';
import { Maximize2, Minimize2, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type { CameraMode, PresenterStatus } from '../types/presenter';
import { SILK_EASE, SPATIAL_SPRING } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface TopTelemetryBarProps {
  displayNameFa: string;
  subtitle: string;
  status: PresenterStatus;
  cameraMode: CameraMode;
  isMuted: boolean;
  canReplay: boolean;
  onToggleCamera: () => void;
  onReplay: () => void;
  onToggleMute: () => void;
}

const STATUS_META: Record<
  PresenterStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  ready: {
    label: 'آماده پاسخ‌گویی',
    dotClass: 'bg-emerald-400 text-emerald-400 shadow-[0_0_10px_#10b981]',
    textClass: 'text-emerald-300/90',
  },
  thinking: {
    label: 'در حال فکر کردن...',
    dotClass: 'bg-amber-400 text-amber-400 shadow-[0_0_10px_#f59e0b]',
    textClass: 'text-amber-300/95',
  },
  speaking: {
    label: 'در حال صحبت...',
    dotClass: 'bg-sky-400 text-sky-400 shadow-[0_0_10px_#38bdf8]',
    textClass: 'text-sky-300/95',
  },
};

export function TopTelemetryBar({
  displayNameFa,
  subtitle,
  status,
  cameraMode,
  isMuted,
  canReplay,
  onToggleCamera,
  onReplay,
  onToggleMute,
}: TopTelemetryBarProps) {
  const statusInfo = STATUS_META[status];
  const cameraLabel = cameraMode === 'portrait' ? 'نمای بالاتنه' : 'نمای نزدیک';

  return (
    <motion.header
      initial={{ y: -18, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ ...SPATIAL_SPRING, delay: 0.16 }}
      className="pointer-events-none fixed top-3 md:top-5 inset-x-0 z-30 flex justify-center px-3 md:px-6"
    >
      <LiquidGlassPanel
        elevated
        className="pointer-events-auto rounded-full px-3.5 py-1.5 md:px-4 md:py-2 max-w-full"
      >
        <div className="flex items-center gap-2.5 md:gap-4">
          {/* Identity + Hardware Status LED */}
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-300 ${statusInfo.dotClass}`}
            />
            <span className="text-sm md:text-[15px] font-semibold tracking-tight text-zinc-100 whitespace-nowrap shrink-0">
              {displayNameFa}
            </span>

            <span
              aria-hidden="true"
              className="hidden sm:block w-px h-4 bg-white/12 shrink-0"
            />
            <span className="hidden sm:block text-xs text-zinc-400 whitespace-nowrap truncate max-w-[190px]">
              {subtitle}
            </span>
          </div>

          <span aria-hidden="true" className="w-px h-4 bg-white/10 shrink-0" />

          {/* Live Dynamic Persian Status */}
          <div
            className="min-w-[98px] md:min-w-[116px] flex items-center justify-center"
            aria-live="polite"
            data-testid="presenter-status"
          >
            <AnimatePresence mode="wait">
              <motion.span
                key={status}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: SILK_EASE }}
                className={`text-[11px] md:text-xs font-medium whitespace-nowrap ${statusInfo.textClass}`}
              >
                {statusInfo.label}
              </motion.span>
            </AnimatePresence>
          </div>

          <span aria-hidden="true" className="w-px h-4 bg-white/10 shrink-0" />

          {/* Three Precision Dark Micro-Neon Hardware Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <NeonIconButton
              icon={
                cameraMode === 'portrait' ? (
                  <Minimize2 size={17} strokeWidth={1.65} />
                ) : (
                  <Maximize2 size={17} strokeWidth={1.65} />
                )
              }
              label={cameraLabel}
              accent="amber"
              active={cameraMode === 'upper-body'}
              onClick={onToggleCamera}
            />

            <NeonIconButton
              icon={<RotateCcw size={17} strokeWidth={1.65} />}
              label="پخش مجدد پاسخ آخر"
              accent="amber"
              disabled={!canReplay}
              onClick={onReplay}
            />

            <NeonIconButton
              icon={
                isMuted ? (
                  <VolumeX size={17} strokeWidth={1.65} />
                ) : (
                  <Volume2 size={17} strokeWidth={1.65} />
                )
              }
              label={isMuted ? 'وصل صدا' : 'قطع صدا'}
              accent="cyan"
              active={!isMuted}
              onClick={onToggleMute}
            />
          </div>
        </div>
      </LiquidGlassPanel>
    </motion.header>
  );
}
