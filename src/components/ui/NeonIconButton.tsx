import React from 'react';
import { motion } from 'motion/react';
import { TACTILE_TAP } from '../../lib/motion';
import { useMagnetic } from '../../hooks/useMagnetic';

export type NeonAccent = 'orange' | 'amber' | 'emerald' | 'crimson';

interface NeonIconButtonProps {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  accent?: NeonAccent;
  active?: boolean;
  disabled?: boolean;
  magnetic?: boolean;
  size?: 'sm' | 'md';
  type?: 'button' | 'submit';
  className?: string;
  haloScale?: number;
}

const ACCENT_MAP: Record<
  NeonAccent,
  {
    color: string;
    glow: string;
    borderHover: string;
    activeSurface: string;
    emitterBg: string;
  }
> = {
  orange: {
    color: '#ea580c',
    glow: 'rgba(249, 115, 22, 0.55)',
    borderHover: 'hover:border-orange-500/45 dark:hover:border-orange-400/45',
    activeSurface:
      '!bg-gradient-to-br !from-orange-500 !to-orange-600 dark:!from-orange-500 dark:!to-orange-600 !border-orange-400/80 dark:!border-orange-300/60 !shadow-[0_6px_18px_-4px_rgba(234,88,12,0.58)]',
    emitterBg: 'bg-orange-400',
  },
  amber: {
    color: '#d97706',
    glow: 'rgba(245, 158, 11, 0.55)',
    borderHover: 'hover:border-amber-500/45 dark:hover:border-amber-400/45',
    activeSurface:
      '!bg-gradient-to-br !from-amber-500 !to-orange-600 dark:!from-amber-500 dark:!to-orange-600 !border-amber-400/80 dark:!border-amber-300/60 !shadow-[0_6px_18px_-4px_rgba(217,119,6,0.55)]',
    emitterBg: 'bg-amber-400',
  },
  emerald: {
    color: '#059669',
    glow: 'rgba(16, 185, 129, 0.55)',
    borderHover: 'hover:border-emerald-500/45 dark:hover:border-emerald-400/45',
    activeSurface:
      '!bg-gradient-to-br !from-emerald-500 !to-teal-600 dark:!from-emerald-500 dark:!to-teal-600 !border-emerald-400/80 dark:!border-emerald-300/60 !shadow-[0_6px_18px_-4px_rgba(16,185,129,0.52)]',
    emitterBg: 'bg-emerald-400',
  },
  crimson: {
    color: '#e11d48',
    glow: 'rgba(244, 63, 94, 0.62)',
    borderHover: 'hover:border-rose-500/45 dark:hover:border-rose-400/45',
    activeSurface:
      '!bg-gradient-to-br !from-rose-500 !to-red-600 dark:!from-rose-500 dark:!to-red-600 !border-rose-400/80 dark:!border-rose-300/60 !shadow-[0_6px_18px_-4px_rgba(225,29,72,0.58)]',
    emitterBg: 'bg-rose-400',
  },
};

export function NeonIconButton({
  icon,
  label,
  onClick,
  accent = 'orange',
  active = false,
  disabled = false,
  magnetic = false,
  size = 'sm',
  type = 'button',
  className = '',
  haloScale = 0,
}: NeonIconButtonProps) {
  const palette = ACCENT_MAP[accent];
  const mag = useMagnetic(0.24, 36);
  const sizeClass = size === 'md' ? 'w-11 h-11' : 'w-10 h-10';

  const buttonEl = (
    <motion.button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active ? true : undefined}
      title={label}
      whileHover={disabled ? undefined : { scale: 1.03 }}
      whileTap={disabled ? undefined : { scale: 0.96 }}
      transition={TACTILE_TAP}
      style={
        {
          '--neon-color': palette.color,
          '--neon-glow': palette.glow,
        } as React.CSSProperties
      }
      className={[
        'group relative inline-flex shrink-0 items-center justify-center rounded-[14px] neon-hardware-housing transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500/60',
        sizeClass,
        active ? palette.activeSurface : palette.borderHover,
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer',
        className,
      ].join(' ')}
    >
      {/* Subtle subsurface halo emitter */}
      <span
        aria-hidden="true"
        className={[
          'pointer-events-none absolute w-5 h-5 rounded-full blur-md transition-opacity duration-300',
          palette.emitterBg,
          active ? 'opacity-40 dark:opacity-65' : 'opacity-0 group-hover:opacity-35 dark:group-hover:opacity-55',
        ].join(' ')}
        style={
          haloScale > 0
            ? { transform: `scale(${(1 + haloScale * 0.95).toFixed(2)})` }
            : undefined
        }
      />

      {/* Icon vector */}
      <span
        className={[
          'relative z-10 flex items-center justify-center transition-all duration-200',
          active
            ? 'text-white'
            : 'text-stone-700 group-hover:text-orange-700 dark:text-orange-100/75 dark:group-hover:text-white',
        ].join(' ')}
      >
        {icon}
      </span>
    </motion.button>
  );

  if (!magnetic) return buttonEl;

  return (
    <motion.div
      ref={mag.ref}
      style={mag.style}
      onPointerMove={mag.handlers.onPointerMove}
      onPointerLeave={mag.handlers.onPointerLeave}
      className="inline-flex shrink-0"
    >
      {buttonEl}
    </motion.div>
  );
}
