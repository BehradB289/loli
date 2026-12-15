import { AnimatePresence, motion } from 'motion/react';
import {
  Maximize2,
  Minimize2,
  Moon,
  RotateCcw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CameraMode, PresenterStatus } from '../types/presenter';
import type { ThemeMode } from '../lib/autumnAtmosphere';
import { SILK_EASE, SPATIAL_SPRING } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface TopTelemetryBarProps {
  displayNameFa: string;
  subtitle: string;
  status: PresenterStatus;
  cameraMode: CameraMode;
  theme: ThemeMode;
  isMuted: boolean;
  canReplay: boolean;
  onToggleCamera: () => void;
  onToggleTheme: () => void;
  onReplay: () => void;
  onToggleMute: () => void;
}

const STATUS_META: Record<
  PresenterStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  ready: {
    label: 'آماده پاسخ‌گویی',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.65)]',
    textClass: 'text-emerald-700 dark:text-emerald-300',
  },
  thinking: {
    label: 'در حال فکر کردن...',
    dotClass: 'bg-amber-500 dark:bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.65)]',
    textClass: 'text-amber-700 dark:text-amber-300',
  },
  speaking: {
    label: 'در حال صحبت...',
    dotClass: 'bg-orange-500 dark:bg-orange-400 shadow-[0_0_8px_rgba(249,115,22,0.75)]',
    textClass: 'text-orange-700 dark:text-orange-300',
  },
};

export function TopTelemetryBar({
  displayNameFa,
  subtitle,
  status,
  cameraMode,
  theme,
  isMuted,
  canReplay,
  onToggleCamera,
  onToggleTheme,
  onReplay,
  onToggleMute,
}: TopTelemetryBarProps) {
  const statusInfo = STATUS_META[status];
  const cameraLabel = cameraMode === 'portrait' ? 'نمای بالاتنه' : 'نمای نزدیک';
  const isDark = theme === 'dark';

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
          {/* Identity + Status Indicator */}
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full transition-colors duration-300 ${statusInfo.dotClass}`}
            />
            <span className="text-sm md:text-[15px] font-bold tracking-tight text-stone-900 dark:text-orange-50 whitespace-nowrap shrink-0">
              {displayNameFa}
            </span>

            <span
              aria-hidden="true"
              className="hidden sm:block w-px h-4 bg-orange-950/12 dark:bg-orange-200/15 shrink-0"
            />
            <span className="hidden sm:block text-xs text-stone-600 dark:text-orange-200/70 whitespace-nowrap truncate max-w-[190px]">
              {subtitle}
            </span>
          </div>

          <span
            aria-hidden="true"
            className="w-px h-4 bg-orange-950/12 dark:bg-orange-200/15 shrink-0"
          />

          {/* Live Dynamic Persian Status */}
          <div
            className="min-w-[96px] md:min-w-[114px] flex items-center justify-center"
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

          <span
            aria-hidden="true"
            className="w-px h-4 bg-orange-950/12 dark:bg-orange-200/15 shrink-0"
          />

          {/* Stage & Theme Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <NeonIconButton
              icon={
                isDark ? (
                  <Sun size={17} strokeWidth={1.7} />
                ) : (
                  <Moon size={17} strokeWidth={1.7} />
                )
              }
              label={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تاریک'}
              accent="orange"
              active={isDark}
              onClick={onToggleTheme}
            />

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
              accent="orange"
              active={!isMuted}
              onClick={onToggleMute}
            />
          </div>
        </div>
      </LiquidGlassPanel>
    </motion.header>
  );
}
