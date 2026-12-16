import { motion } from 'motion/react';
import {
  ChevronsUp,
  Compass,
  Footprints,
  Glasses,
  Hand,
  Heart,
  Music,
  RefreshCw,
  Wind,
} from 'lucide-react';
import type { AgentLiveStatus, AvatarAction } from '../types/presenter';
import { SPATIAL_SPRING } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface StageActionBarProps {
  activeAction: AvatarAction | null;
  isAutonomousMode: boolean;
  liveStatus: AgentLiveStatus;
  onToggleAutonomous: () => void;
  onTriggerAction: (action: AvatarAction) => void;
}

const ACTIONS: ReadonlyArray<{
  id: AvatarAction;
  label: string;
  accent: 'orange' | 'amber';
  icon: typeof Footprints;
}> = [
  { id: 'walk', label: 'قدم زدن باوقار', accent: 'orange', icon: Footprints },
  { id: 'dance', label: 'رقص شاد', accent: 'amber', icon: Music },
  { id: 'wave', label: 'سلام و دست تکان دادن', accent: 'orange', icon: Hand },
  { id: 'spin', label: 'چرخیدن شاد', accent: 'amber', icon: RefreshCw },
  { id: 'catpose', label: 'ژست باوقار اژدرخان', accent: 'orange', icon: Glasses },
  { id: 'jump', label: 'پرش خوشحال', accent: 'amber', icon: ChevronsUp },
  { id: 'bow', label: 'تعظیم محترمانه', accent: 'orange', icon: Heart },
  { id: 'stretch', label: 'کشش و ریلکس', accent: 'amber', icon: Wind },
];

/**
 * Smart Spatial Autonomous Stage Capsule:
 * - Lets Luna decide on her own where to walk and which expressive animation to perform
 * - Shows Luna's live self-directed state in crisp Persian
 * - Provides 8 tactile triggers harmonized with the autumn orange dual theme
 */
export function StageActionBar({
  activeAction,
  isAutonomousMode,
  liveStatus,
  onToggleAutonomous,
  onTriggerAction,
}: StageActionBarProps) {
  const effectiveActive = activeAction ?? liveStatus.activeAction;

  return (
    <aside
      aria-label="پنل هوشمند حرکات و انیمیشن‌های اژدرخان"
      data-testid="stage-action-bar"
      className="pointer-events-none fixed left-1/2 -translate-x-1/2 top-[76px] md:left-6 md:translate-x-0 md:top-1/2 md:-translate-y-1/2 z-20 max-w-[96vw]"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ ...SPATIAL_SPRING, delay: 0.28 }}
        className="flex flex-col items-center md:items-start gap-2"
      >
        <LiquidGlassPanel
          elevated
          className="pointer-events-auto rounded-full md:rounded-2xl px-2 py-1.5 md:p-2"
        >
          <div className="flex flex-row md:flex-col items-center gap-1.5 md:gap-2">
            {/* Smart Autonomous Decision Engine Toggle */}
            <div className="flex items-center md:w-full md:justify-between md:gap-2 md:pb-2 md:border-b md:border-orange-950/10 dark:md:border-orange-200/12">
              <NeonIconButton
                icon={<Compass size={16} strokeWidth={1.7} />}
                label={
                  isAutonomousMode
                    ? 'حالت هوشمند فعال — اژدرخان خودش تصمیم می‌گیرد'
                    : 'حالت هوشمند غیرفعال — کنترل دستی'
                }
                accent="emerald"
                active={isAutonomousMode}
                onClick={onToggleAutonomous}
                className="!w-8 !h-8 md:!w-9 md:!h-9 !rounded-full md:!rounded-xl"
              />

              <div className="hidden md:flex flex-col items-end min-w-0 flex-1 pl-0.5">
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full transition-all duration-300 ${
                      isAutonomousMode
                        ? 'bg-emerald-500 dark:bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.65)]'
                        : 'bg-stone-400 dark:bg-stone-500'
                    }`}
                  />
                  <span className="text-[11px] font-semibold text-stone-900 dark:text-orange-50 whitespace-nowrap">
                    {isAutonomousMode ? 'هوشمند' : 'دستی'}
                  </span>
                </div>
                <span
                  data-testid="agent-live-label"
                  className="text-[10px] text-stone-600 dark:text-orange-200/70 truncate max-w-[68px]"
                >
                  {liveStatus.labelFa}
                </span>
              </div>
            </div>

            {/* Subtle vertical hairline divider on mobile */}
            <span
              aria-hidden="true"
              className="block md:hidden h-5 w-px bg-orange-950/12 dark:bg-orange-200/15 shrink-0"
            />

            {/* 8 Expressive Full-Body Animations Grid */}
            <div className="flex flex-row md:grid md:grid-cols-2 items-center gap-1 md:gap-1.5">
              {ACTIONS.map((item) => {
                const Icon = item.icon;
                const isActive = effectiveActive === item.id;
                return (
                  <NeonIconButton
                    key={item.id}
                    icon={<Icon size={15} strokeWidth={1.7} />}
                    label={item.label}
                    accent={item.accent}
                    active={isActive}
                    onClick={() => onTriggerAction(item.id)}
                    className="!w-8 !h-8 md:!w-10 md:!h-10 !rounded-full md:!rounded-[14px]"
                  />
                );
              })}
            </div>
          </div>
        </LiquidGlassPanel>
      </motion.div>
    </aside>
  );
}
