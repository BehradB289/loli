import React, { useCallback, useRef } from 'react';

interface LiquidGlassPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  reactive?: boolean;
  elevated?: boolean;
  className?: string;
}

const NOISE_SVG_DATA_URI =
  "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/**
 * Apple visionOS-inspired Refractive Liquid Glass container.
 * Uses rAF-throttled DOM custom properties (--glass-x, --glass-y) for zero React re-renders.
 */
export function LiquidGlassPanel({
  children,
  reactive = false,
  elevated = false,
  className = '',
  onPointerMove,
  onPointerLeave,
  ...rest
}: LiquidGlassPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingCoordsRef = useRef<{ x: number; y: number } | null>(null);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        pendingCoordsRef.current = {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        };

        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null;
            const node = containerRef.current;
            const coords = pendingCoordsRef.current;
            if (node && coords) {
              node.style.setProperty('--glass-x', `${coords.x.toFixed(1)}px`);
              node.style.setProperty('--glass-y', `${coords.y.toFixed(1)}px`);
            }
          });
        }
      }
      onPointerMove?.(e);
    },
    [onPointerMove],
  );

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (el) {
        el.style.setProperty('--glass-x', '50%');
        el.style.setProperty('--glass-y', '0%');
      }
      onPointerLeave?.(e);
    },
    [onPointerLeave],
  );

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={[
        'liquid-glass-panel overflow-hidden',
        elevated ? 'liquid-glass-panel-elevated' : '',
        reactive ? 'liquid-glass-reactive' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {/* Internal cursor-tracked specular light reflection */}
      <div
        aria-hidden="true"
        className="liquid-glass-sheen pointer-events-none absolute inset-0 rounded-[inherit]"
      />
      {/* Optical micro-grain anti-banding layer */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-[0.025] mix-blend-overlay"
        style={{ backgroundImage: NOISE_SVG_DATA_URI }}
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
