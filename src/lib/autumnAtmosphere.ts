export type ThemeMode = 'light' | 'dark';

export interface AutumnSceneTheme {
  fogColor: string;
  fogDensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  keyColor: string;
  keyIntensity: number;
  fillColor: string;
  fillIntensity: number;
  rimColor: string;
  rimIntensity: number;
  floorColor: string;
  daisColor: string;
  ringColor: string;
  ringOpacityBase: number;
  rainColor: string;
  rainOpacity: number;
  rippleColor: string;
  rippleOpacity: number;
  shadowOpacity: number;
  stageGradientCss: string;
  vignetteCss: string;
}

export const AUTUMN_LEAF_PALETTE: ReadonlyArray<string> = [
  '#facc15', // sunlit autumn yellow
  '#fbbf24', // golden amber-yellow
  '#fde047', // bright ginkgo gold
  '#fb923c', // warm tangerine orange
  '#f97316', // vivid autumn maple orange
  '#ea580c', // deep burnt orange
  '#f59e0b', // honey marigold
  '#d97706', // rich russet amber
];

export function getAutumnSceneTheme(theme: ThemeMode): AutumnSceneTheme {
  if (theme === 'dark') {
    return {
      fogColor: '#1a0f0a',
      fogDensity: 0.115,
      hemiSky: '#ffd9b3',
      hemiGround: '#3d1f12',
      hemiIntensity: 0.78,
      keyColor: '#ffe4c4',
      keyIntensity: 1.85,
      fillColor: '#f59e0b',
      fillIntensity: 0.56,
      rimColor: '#f97316',
      rimIntensity: 2.1,
      floorColor: '#170d09',
      daisColor: '#281710',
      ringColor: '#fb923c',
      ringOpacityBase: 0.26,
      rainColor: '#ffdcb8',
      rainOpacity: 0.24,
      rippleColor: '#fdba74',
      rippleOpacity: 0.18,
      shadowOpacity: 0.56,
      stageGradientCss:
        'radial-gradient(ellipse at 50% 34%, #3c1e12 0%, #24120c 42%, #150b08 76%, #0c0605 100%)',
      vignetteCss:
        'radial-gradient(circle at 50% 44%, transparent 40%, rgba(10, 5, 3, 0.54) 100%)',
    };
  }

  return {
    fogColor: '#fae4cc',
    fogDensity: 0.095,
    hemiSky: '#fff8ef',
    hemiGround: '#e6b88a',
    hemiIntensity: 1.15,
    keyColor: '#fff4e4',
    keyIntensity: 2.05,
    fillColor: '#fed7aa',
    fillIntensity: 0.72,
    rimColor: '#f97316',
    rimIntensity: 1.55,
    floorColor: '#f5dcc2',
    daisColor: '#edd2b5',
    ringColor: '#ea580c',
    ringOpacityBase: 0.22,
    rainColor: '#c27a44',
    rainOpacity: 0.23,
    rippleColor: '#ea580c',
    rippleOpacity: 0.15,
    shadowOpacity: 0.28,
    stageGradientCss:
      'radial-gradient(ellipse at 50% 30%, #fffaf4 0%, #ffeedb 44%, #fbd7b4 78%, #f1be8e 100%)',
    vignetteCss:
      'radial-gradient(circle at 50% 44%, transparent 48%, rgba(194, 102, 34, 0.14) 100%)',
  };
}

export interface FallingLeafSeed {
  x: number;
  y: number;
  z: number;
  fallSpeed: number;
  swayAmp: number;
  swayFreq: number;
  driftSpeed: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scale: number;
  phase: number;
  colorIndex: number;
}

export interface SettledLeafSeed {
  x: number;
  y: number;
  z: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  scale: number;
  colorIndex: number;
}

export interface RainDropSeed {
  x: number;
  y: number;
  z: number;
  speed: number;
  length: number;
  driftX: number;
}

export interface RainRippleSeed {
  x: number;
  z: number;
  phase: number;
  period: number;
  maxScale: number;
}

/** Deterministic pseudo-random generator (Mulberry32) for consistent, repeatable beauty. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateFallingLeaves(count = 88): FallingLeafSeed[] {
  const rand = mulberry32(20261215);
  const leaves: FallingLeafSeed[] = [];

  for (let i = 0; i < count; i++) {
    // Spread richly behind and beside Luna; keep immediate camera-to-face corridor airy
    const isForegroundFlank = i % 5 === 0;
    let x = (rand() - 0.5) * 6.4;
    let z = -3.8 + rand() * 4.4;
    if (isForegroundFlank) {
      x = (rand() > 0.5 ? 1 : -1) * (0.95 + rand() * 1.9);
      z = 0.25 + rand() * 1.15;
    } else if (z > -0.35 && Math.abs(x) < 0.72) {
      z -= 1.35;
    }

    leaves.push({
      x,
      y: 0.1 + rand() * 3.8,
      z,
      fallSpeed: 0.22 + rand() * 0.24,
      swayAmp: 0.18 + rand() * 0.32,
      swayFreq: 0.55 + rand() * 0.65,
      driftSpeed: 0.06 + rand() * 0.09,
      spinX: (rand() - 0.5) * 1.4,
      spinY: (rand() - 0.5) * 1.8,
      spinZ: (rand() - 0.5) * 1.3,
      rotX: rand() * Math.PI * 2,
      rotY: rand() * Math.PI * 2,
      rotZ: rand() * Math.PI * 2,
      scale: 0.78 + rand() * 0.68,
      phase: rand() * Math.PI * 2,
      colorIndex: i % AUTUMN_LEAF_PALETTE.length,
    });
  }
  return leaves;
}

export function stepFallingLeaf(leaf: FallingLeafSeed, dt: number, elapsed: number): {
  x: number;
  y: number;
  z: number;
  rotX: number;
  rotY: number;
  rotZ: number;
} {
  leaf.y -= leaf.fallSpeed * dt;
  leaf.x += leaf.driftSpeed * dt;
  leaf.rotX += leaf.spinX * dt;
  leaf.rotY += leaf.spinY * dt;
  leaf.rotZ += leaf.spinZ * dt;

  if (leaf.y < 0.02) {
    leaf.y = 3.55 + ((leaf.phase * 0.41) % 0.65);
  }
  if (leaf.x > 3.6) {
    leaf.x = -3.4;
  }

  const swayX = Math.sin(elapsed * leaf.swayFreq + leaf.phase) * leaf.swayAmp;
  const flutterZ = Math.cos(elapsed * (leaf.swayFreq * 0.85) + leaf.phase) * (leaf.swayAmp * 0.45);
  return {
    x: leaf.x + swayX,
    y: leaf.y,
    z: leaf.z + flutterZ,
    rotX: leaf.rotX + Math.sin(elapsed * 1.4 + leaf.phase) * 0.28,
    rotY: leaf.rotY,
    rotZ: leaf.rotZ + Math.cos(elapsed * 1.1 + leaf.phase) * 0.22,
  };
}

export function generateSettledLeaves(count = 26): SettledLeafSeed[] {
  const rand = mulberry32(991042);
  const leaves: SettledLeafSeed[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.25;
    const radius = 0.88 + rand() * 1.85;
    leaves.push({
      x: Math.cos(angle) * radius,
      y: 0.012 + (i % 3) * 0.002,
      z: Math.sin(angle) * radius * 0.85 - 0.2,
      rotY: rand() * Math.PI * 2,
      tiltX: (rand() - 0.5) * 0.14,
      tiltZ: (rand() - 0.5) * 0.14,
      scale: 0.72 + rand() * 0.55,
      colorIndex: i % AUTUMN_LEAF_PALETTE.length,
    });
  }
  return leaves;
}

export function generateRainDrops(count = 190): RainDropSeed[] {
  const rand = mulberry32(448811);
  const drops: RainDropSeed[] = [];
  for (let i = 0; i < count; i++) {
    let x = (rand() - 0.5) * 7.4;
    let z = -4.2 + rand() * 5.2;
    // Keep delicate drizzle slightly outside the immediate face corridor so expressions stay crisp
    if (z > -0.35 && Math.abs(x) < 0.62) {
      z -= 1.25;
    }
    drops.push({
      x,
      y: 0.05 + rand() * 4.4,
      z,
      speed: 1.75 + rand() * 0.85,
      length: 0.16 + rand() * 0.16,
      driftX: 0.14 + rand() * 0.08,
    });
  }
  return drops;
}

export function stepRainDrop(drop: RainDropSeed, dt: number): void {
  drop.y -= drop.speed * dt;
  drop.x += drop.driftX * dt;
  if (drop.y < 0.04) {
    drop.y = 4.2 + (drop.length * 1.5);
  }
  if (drop.x > 3.9) {
    drop.x = -3.7;
  }
}

export function generateRainRipples(count = 20): RainRippleSeed[] {
  const rand = mulberry32(773355);
  const ripples: RainRippleSeed[] = [];
  for (let i = 0; i < count; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = 0.65 + rand() * 1.85;
    ripples.push({
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius * 0.82 - 0.15,
      phase: rand(),
      period: 1.6 + rand() * 1.4,
      maxScale: 0.11 + rand() * 0.1,
    });
  }
  return ripples;
}
