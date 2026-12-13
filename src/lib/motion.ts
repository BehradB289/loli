export const SPATIAL_SPRING = {
  type: 'spring' as const,
  stiffness: 290,
  damping: 30,
  mass: 0.9,
};

export const TACTILE_TAP = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 26,
};

export const SILK_EASE = [0.22, 1, 0.36, 1] as const;
