import { motion } from 'motion/react';
import { Footprints, Hand, Music, RefreshCw } from 'lucide-react';
import type { AvatarAction } from '../types/presenter';
import { SPATIAL_SPRING } from '../lib/motion';
import { LiquidGlassPanel } from './ui/LiquidGlassPanel';
import { NeonIconButton } from './ui/NeonIconButton';

interface StageActionBarProps {
  activeAction: AvatarAction | null;
  onTriggerAction: (action: AvatarAction) => void;
}

const ACTIONS: ReadonlyArray<{
  id: AvatarAction;
  label: string;
  accent: 'amber' | 'cyan';
  icon: typeof Footprints;
}> = [
  { id: 'walk', label: 'قدم زدن روی صحنه', accent: 'amber', icon: Footprints },
  { id: 'dance', label: 'رقص شاد', accent: 'cyan', icon: Music },
  { id: 'wave', label: 'سلام و دست تکان دادن', accent: 'amber', icon: Hand },
  { id: 'spin', label: 'چرخیدن شاد', accent: 'cyan', icon: RefreshCw },
];

/**
 * Compact Spatial Micro-Neon Stage Action Capsule:
 * Lets visitors trigger lively walking, dancing, waving, and spinning animations
 * without obstructing Luna's central 3D stage.
 */
export function StageActionBar({ activeAction, onTriggerAction }: StageActionBarProps) {
  return (
    <aside
      aria-label="حرکات و انیمیشن‌های لونا"
      data-testid="stage-action-bar"
      className="pointer-events-none fixed left-1/2 -translate-x-1/2 top-[76px] md:left-6 md:translate-x-0 md:top-1/2 md:-translate-y-1/2 z-20"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ ...SPATIAL_SPRING, delay: 0.28 }}
      >
        <LiquidGlassPanel
          elevated
          className="pointer-events-auto rounded-full md:rounded-2xl p-1.5"
        >
          <div className="flex flex-row md:flex-col items-center gap-1.5">
            {ACTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <NeonIconButton
                  key={item.id}
                  icon={<Icon size={17} strokeWidth={1.65} />}
                  label={item.label}
                  accent={item.accent}
                  active={activeAction === item.id}
                  onClick={() => onTriggerAction(item.id)}
                />
              );
            })}
          </div>
        </LiquidGlassPanel>
      </motion.div>
    </aside>
  );
}
