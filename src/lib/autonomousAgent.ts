export type AgentAttentionMode =
  | 'explore'
  | 'engage-user'
  | 'inspect-card'
  | 'thinking'
  | 'speaking';

export interface AutonomousAgentState {
  mode: AgentAttentionMode;
  /** Next timestamp (sec) to pick a new curious gaze target. */
  nextGazeShiftAt: number;
  /** Next timestamp (sec) to pick a new comfortable stage waypoint. */
  nextRoamShiftAt: number;
  /** Autonomous gaze point in normalized world-relative offsets. */
  gazeTargetX: number;
  gazeTargetY: number;
  /** Autonomous roaming target on the sanctuary stage (multiplied by modelHeight). */
  roamTargetX: number;
  roamTargetZ: number;
  roamBodyYaw: number;
  /** Subtle head tilt curiosity angle (radians). */
  curiosityRoll: number;
  /** Deterministic pseudo-random seed for smooth reproducible variation. */
  seed: number;
}

export interface AgentContextInput {
  elapsed: number;
  pointerX: number;
  pointerY: number;
  pointerAgeSec: number;
  isSpeaking: boolean;
  isThinking: boolean;
  isGlancingAtCard: boolean;
  isHeadTouched: boolean;
  speechEnergy: number;
  modelHeight: number;
  cardYaw: number;
}

export interface AgentPoseTargets {
  /** World root position offset (meters) on the stage. */
  rootX: number;
  rootY: number;
  rootZ: number;
  /** World root facing yaw (radians; positive turns toward viewer's right). */
  rootYaw: number;
  /** World-space gaze target offset relative to head center. */
  lookWorldX: number;
  lookWorldY: number;
  lookWorldZ: number;
  /** Head/neck yaw (positive = viewer right), pitchDown (positive = nod down), rollRight (positive = tilt toward viewer right). */
  headYaw: number;
  headPitchDown: number;
  headRollRight: number;
  /** Expressive torso sway & breath. */
  hipsX: number;
  spineYaw: number;
  spinePitchDown: number;
  spineRollRight: number;
  chestPitchDown: number;
  /** Expressive arm gesture offsets (added cleanly to relaxed pose). */
  leftArmLift: number;
  rightArmLift: number;
  leftArmForward: number;
  rightArmForward: number;
  leftElbowBend: number;
  rightElbowBend: number;
  /** Subtle knee/leg weight shift so standing feels alive. */
  leftLegPitch: number;
  rightLegPitch: number;
}

function nextPseudoRandom(seed: number): [number, number] {
  const next = (seed * 1664525 + 1013904223) >>> 0;
  return [next / 0xffffffff, next];
}

export function createAutonomousAgentState(initialSeed = 42197): AutonomousAgentState {
  return {
    mode: 'explore',
    nextGazeShiftAt: 1.8,
    nextRoamShiftAt: 3.2,
    gazeTargetX: 0.08,
    gazeTargetY: 0.04,
    roamTargetX: -0.04,
    roamTargetZ: 0.0,
    roamBodyYaw: 0.04,
    curiosityRoll: 0.03,
    seed: initialSeed >>> 0,
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Pure-logic sentient agent director: decides where Luna looks, how she drifts and shifts
 * her weight across the stage, and how her head/torso/arms respond expressively.
 */
export function stepAutonomousAgent(
  state: AutonomousAgentState,
  input: AgentContextInput,
): AgentPoseTargets {
  const {
    elapsed,
    pointerX,
    pointerY,
    pointerAgeSec,
    isSpeaking,
    isThinking,
    isGlancingAtCard,
    isHeadTouched,
    speechEnergy,
    modelHeight,
    cardYaw,
  } = input;

  const h = clamp(modelHeight || 1.45, 0.55, 2.2);

  // 1. Determine current living attention mode
  if (isGlancingAtCard) {
    state.mode = 'inspect-card';
  } else if (isSpeaking) {
    state.mode = 'speaking';
  } else if (isThinking) {
    state.mode = 'thinking';
  } else if (pointerAgeSec < 3.4) {
    state.mode = 'engage-user';
  } else {
    state.mode = 'explore';
  }

  // 2. Periodically choose new autonomous curious gaze points when exploring
  if (elapsed >= state.nextGazeShiftAt) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    const [r3, s3] = nextPseudoRandom(s2);
    const [r4, s4] = nextPseudoRandom(s3);
    state.seed = s4;

    // 45% chance she warmly checks back in with the viewer, 55% she explores her surroundings
    if (r1 < 0.45) {
      state.gazeTargetX = (r2 - 0.5) * 0.24;
      state.gazeTargetY = (r3 - 0.45) * 0.14;
      state.curiosityRoll = (r2 - 0.5) * 0.09;
    } else {
      state.gazeTargetX = (r2 - 0.5) * 1.15;
      state.gazeTargetY = (r3 - 0.42) * 0.52;
      state.curiosityRoll = (r2 - 0.5) * 0.13;
    }
    state.nextGazeShiftAt = elapsed + 2.1 + r4 * 3.1;
  }

  // 3. Periodically choose gentle free-roaming stage positions & relaxed facing angles
  if (elapsed >= state.nextRoamShiftAt) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    const [r3, s3] = nextPseudoRandom(s2);
    state.seed = s3;

    // Keep slightly left-biased on desktop so she stays clear of the right-side ShowcaseCard
    state.roamTargetX = (r1 - 0.58) * 0.32 * h;
    state.roamTargetZ = (r2 - 0.5) * 0.18 * h;
    state.roamBodyYaw = (r1 - 0.48) * 0.26;
    state.nextRoamShiftAt = elapsed + 4.8 + r3 * 4.2;
  }

  // 4. Organic breathing & weight-shift rhythm
  const breath = Math.sin(elapsed * 1.65);
  const weightShift = Math.sin(elapsed * 0.62);
  const gentleFloat = Math.sin(elapsed * 1.24) * 0.008 * h;

  // 5. Resolve target gaze & body orientation for the active state
  let lookX = state.gazeTargetX;
  let lookY = state.gazeTargetY;
  let rootYaw = state.roamBodyYaw;
  let rootX = state.roamTargetX;
  let rootZ = state.roamTargetZ;
  let headRollRight = state.curiosityRoll;

  if (state.mode === 'inspect-card') {
    // RTL ShowcaseCard is on viewer's RIGHT (+X)
    const positiveYaw = Math.abs(cardYaw || 0.24);
    lookX = 0.85;
    lookY = -0.04;
    rootYaw = positiveYaw * 0.65;
    headRollRight = 0.065;
  } else if (state.mode === 'thinking') {
    // Thoughtful upward-sideways pondering gaze
    lookX = 0.42 * Math.sin(elapsed * 0.75);
    lookY = 0.26 + Math.sin(elapsed * 1.1) * 0.06;
    headRollRight = 0.095 * Math.cos(elapsed * 0.55);
    rootZ = state.roamTargetZ + 0.03 * h;
  } else if (state.mode === 'speaking') {
    // Attentive, animated engagement toward user with subtle expressive glance shifts
    const talkDrift = Math.sin(elapsed * 0.95) * 0.18;
    lookX = clamp(pointerAgeSec < 5 ? pointerX * 0.42 + talkDrift : talkDrift, -0.55, 0.55);
    lookY = clamp(pointerAgeSec < 5 ? pointerY * 0.22 : 0.04, -0.25, 0.28);
    rootYaw = clamp(lookX * 0.22, -0.22, 0.22);
    rootZ = state.roamTargetZ + 0.04 * h; // leans subtly closer when presenting
    headRollRight = Math.sin(elapsed * 1.85) * 0.065;
  } else if (state.mode === 'engage-user') {
    lookX = clamp(pointerX * 0.88, -0.92, 0.92);
    lookY = clamp(pointerY * 0.44, -0.42, 0.44);
    rootYaw = clamp(pointerX * 0.2 + state.roamBodyYaw * 0.35, -0.28, 0.28);
    headRollRight = clamp(pointerX * 0.06 + Math.sin(elapsed * 0.7) * 0.03, -0.1, 0.1);
  }

  // Playful head-touch bounce
  const touchWiggle = isHeadTouched ? Math.sin(elapsed * 13) * 0.09 : 0;
  if (isHeadTouched) {
    headRollRight = 0.11 + touchWiggle;
  }

  // Speech cadence nod (positive pitchDown = nod downward)
  const speechNod = speechEnergy > 0.03 ? Math.sin(elapsed * 5.8) * 0.045 * speechEnergy : 0;
  const headYaw = clamp(lookX * 0.36 - rootYaw * 0.45, -0.44, 0.44);
  // Look UP (lookY > 0) -> pitchDown is NEGATIVE; Look DOWN (lookY < 0) -> pitchDown is POSITIVE
  const headPitchDown = clamp(-lookY * 0.28 + speechNod, -0.28, 0.28);

  // Expressive anime arm choreography (silky & natural while speaking or idling)
  const talkAmp = isSpeaking ? 0.55 + speechEnergy * 0.95 : isThinking ? 0.28 : 0.08;
  const leftArmLift = Math.max(0, Math.sin(elapsed * 2.1) * 0.16 * talkAmp);
  const rightArmLift = Math.max(0, Math.sin(elapsed * 2.45 + 1.8) * 0.22 * talkAmp);
  const leftArmForward = 0.07 + Math.sin(elapsed * 1.6 + 0.6) * 0.08 * talkAmp;
  const rightArmForward =
    0.08 +
    (isGlancingAtCard ? 0.16 : 0) +
    Math.sin(elapsed * 1.9 + 2.1) * 0.11 * talkAmp;
  const leftElbowBend = 0.22 + (isSpeaking ? 0.28 * speechEnergy : 0) + Math.sin(elapsed * 1.8) * 0.05;
  const rightElbowBend =
    0.24 +
    (isThinking ? 0.34 : isSpeaking ? 0.36 * speechEnergy : 0) +
    Math.cos(elapsed * 2.0) * 0.06;

  return {
    rootX: rootX + weightShift * 0.025 * h,
    rootY: Math.abs(gentleFloat) * 0.25,
    rootZ,
    rootYaw,
    lookWorldX: lookX * 1.35,
    lookWorldY: lookY * 0.72,
    lookWorldZ: 2.4,
    headYaw,
    headPitchDown,
    headRollRight,
    hipsX: weightShift * 0.014 * h,
    spineYaw: clamp(headYaw * 0.28 + weightShift * 0.04, -0.18, 0.18),
    spinePitchDown: breath * 0.015 + (isSpeaking ? 0.025 * speechEnergy : 0),
    spineRollRight: weightShift * 0.032,
    chestPitchDown: breath * 0.022,
    leftArmLift,
    rightArmLift,
    leftArmForward,
    rightArmForward,
    leftElbowBend,
    rightElbowBend,
    leftLegPitch: weightShift * 0.028,
    rightLegPitch: -weightShift * 0.028,
  };
}
