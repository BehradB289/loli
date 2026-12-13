import React from 'react';
import { motion } from 'motion/react';
import { TACTILE_TAP } from '../../lib/motion';
import { useMagnetic } from '../../hooks/useMagnetic';

export type NeonAccent = 'amber' | 'cyan' | 'emerald' | 'crimson';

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
    borderActive: string;
    emitterBg: string;
  }
> = {
  amber: {
    color: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.65)',
    borderHover: 'hover:border-amber-400/35',
    borderActive: 'border-amber-400/45',
    emitterBg: 'bg-amber-400',
  },
  cyan: {
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.65)',
    borderHover: 'hover:border-sky-400/35',
    borderActive: 'border-sky-400/45',
    emitterBg: 'bg-sky-400',
  },
  emerald: {
    color: '#10b981',
    glow: 'rgba(16, 185, 129, 0.65)',
    borderHover: 'hover:border-emerald-400/35',
    borderActive: 'border-emerald-400/45',
    emitterBg: 'bg-emerald-400',
  },
  crimson: {
    color: '#fb7185',
    glow: 'rgba(251, 113, 133, 0.72)',
    borderHover: 'hover:border-rose-400/40',
    borderActive: 'border-rose-400/55',
    emitterBg: 'bg-rose-400',
  },
};

export function NeonIconButton({
  icon,
  label,
  onClick,
  accent = 'amber',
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
        'group relative inline-flex shrink-0 items-center justify-center rounded-[14px] neon-hardware-housing transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60',
        sizeClass,
        active ? palette.borderActive : palette.borderHover,
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer',
        className,
      ].join(' ')}
    >
      {/* Live audio-reactive or subsurface micro-LED emitter */}
      <span
        aria-hidden="true"
        className={[
          'pointer-events-none absolute w-5 h-5 rounded-full blur-md transition-opacity duration-300',
          palette.emitterBg,
          active ? 'opacity-75' : 'opacity-0 group-hover:opacity-65',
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
            ? 'text-white [filter:drop-shadow(0_0_8px_var(--neon-glow))]'
            : 'text-zinc-400 group-hover:text-white group-hover:[filter:drop-shadow(0_0_8px_var(--neon-glow))]',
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
