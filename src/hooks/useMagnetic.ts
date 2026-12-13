import { useCallback, useRef } from 'react';
import { useMotionValue, useSpring } from 'motion/react';

/**
 * Magnetic cursor gravity hook (zero React re-renders).
 * Pulls interactive hardware controls subtly toward the pointer within a 36px field.
 */
export function useMagnetic(strength = 0.24, maxDistance = 36) {
  const ref = useRef<HTMLDivElement | null>(null);
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);

  const x = useSpring(rawX, { stiffness: 360, damping: 24, mass: 0.45 });
  const y = useSpring(rawY, { stiffness: 360, damping: 24, mass: 0.45 });

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const node = ref.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const dx = e.clientX - centerX;
      const dy = e.clientY - centerY;
      const clampedX = Math.max(-maxDistance, Math.min(maxDistance, dx));
      const clampedY = Math.max(-maxDistance, Math.min(maxDistance, dy));
      rawX.set(clampedX * strength);
      rawY.set(clampedY * strength);
    },
    [maxDistance, rawX, rawY, strength],
  );

  const onPointerLeave = useCallback(() => {
    rawX.set(0);
    rawY.set(0);
  }, [rawX, rawY]);

  return {
    ref,
    style: { x, y },
    handlers: {
      onPointerMove,
      onPointerLeave,
    },
  };
}
