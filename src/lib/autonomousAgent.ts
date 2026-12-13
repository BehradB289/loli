import type { AvatarAction } from '../types/presenter';

export type AgentAttentionMode =
  | 'explore'
  | 'walking'
  | 'engage-user'
  | 'inspect-card'
  | 'thinking'
  | 'speaking'
  | 'dancing'
  | 'waving'
  | 'spinning';

export interface ActiveEmote {
  kind: Exclude<AvatarAction, 'walk'>;
  startedAt: number;
  durationSec: number;
  startYaw: number;
}

export interface AutonomousAgentState {
  mode: AgentAttentionMode;
  nextGazeShiftAt: number;
  nextRoamShiftAt: number;
  gazeTargetX: number;
  gazeTargetY: number;
  /** Current world stage position (updated smoothly during real walking steps). */
  currentX: number;
  currentZ: number;
  currentYaw: number;
  /** Destination stage waypoint for real walking locomotion. */
  roamTargetX: number;
  roamTargetZ: number;
  idleFacingYaw: number;
  /** Accumulated walking gait phase (radians). */
  walkPhase: number;
  /** Smoothed walk blend factor [0..1]. */
  walkBlend: number;
  curiosityRoll: number;
  activeEmote: ActiveEmote | null;
  seed: number;
}

export interface AgentContextInput {
  elapsed: number;
  dt: number;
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
  rootX: number;
  rootY: number;
  rootZ: number;
  rootYaw: number;
  lookWorldX: number;
  lookWorldY: number;
  lookWorldZ: number;
  headYaw: number;
  headPitchDown: number;
  headRollRight: number;
  hipsRollRight: number;
  spineYaw: number;
  spinePitchDown: number;
  spineRollRight: number;
  chestPitchDown: number;
  /** Arm raise angles (0 = relaxed at sides ~66 deg down, ~1.5 = lifted cheerfully above shoulder). */
  leftArmLift: number;
  rightArmLift: number;
  /** Arm forward/backward swing angles (positive = forward). */
  leftArmForward: number;
  rightArmForward: number;
  /** Elbow forward bend angles (positive = bent forward). */
  leftElbowBend: number;
  rightElbowBend: number;
  /** Extra playful forearm tilt (used for wave/dance rhythm). */
  leftForearmTilt: number;
  rightForearmTilt: number;
  /** Full bipedal walking & dance leg kinematics (positive legForward = forward, kneeBend = backward). */
  leftLegForward: number;
  rightLegForward: number;
  leftKneeBend: number;
  rightKneeBend: number;
  leftFootPitch: number;
  rightFootPitch: number;
  /** Additional cheerful smile boost during dance / wave / spin. */
  emoteHappyBoost: number;
  emoteRelaxedBoost: number;
}

function nextPseudoRandom(seed: number): [number, number] {
  const next = (seed * 1664525 + 1013904223) >>> 0;
  return [next / 0xffffffff, next];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export function createAutonomousAgentState(initialSeed = 42197): AutonomousAgentState {
  return {
    mode: 'explore',
    nextGazeShiftAt: 1.8,
    nextRoamShiftAt: 5.5,
    gazeTargetX: 0.08,
    gazeTargetY: 0.04,
    currentX: -0.05,
    currentZ: 0.0,
    currentYaw: 0.04,
    roamTargetX: -0.05,
    roamTargetZ: 0.0,
    idleFacingYaw: 0.04,
    walkPhase: 0,
    walkBlend: 0,
    curiosityRoll: 0.03,
    activeEmote: null,
    seed: initialSeed >>> 0,
  };
}

/** Pick a scenic destination on the sanctuary dais at least a noticeable walk away. */
function pickWalkDestination(state: AutonomousAgentState, modelHeight: number): void {
  const h = clamp(modelHeight || 1.45, 0.55, 2.2);
  let bestX = state.currentX;
  let bestZ = state.currentZ;

  for (let attempt = 0; attempt < 4; attempt++) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    state.seed = s2;

    // Keep left-of-center sanctuary stage zone clear of the right-side ShowcaseCard
    const candX = (r1 - 0.62) * 0.85 * h;
    const candZ = (r2 - 0.5) * 0.48 * h;
    const dist = Math.hypot(candX - state.currentX, candZ - state.currentZ);
    bestX = candX;
    bestZ = candZ;
    if (dist >= 0.28 * h) break;
  }

  state.roamTargetX = clamp(bestX, -0.58 * h, 0.26 * h);
  state.roamTargetZ = clamp(bestZ, -0.32 * h, 0.32 * h);
  state.idleFacingYaw = clamp(-state.roamTargetX * 0.35, -0.24, 0.24);
}

/** Trigger an interactive full-body stage action (walk, dance, wave, or spin). */
export function triggerAgentAction(
  state: AutonomousAgentState,
  action: AvatarAction,
  elapsed: number,
  modelHeight: number,
): void {
  if (action === 'walk') {
    state.activeEmote = null;
    pickWalkDestination(state, modelHeight);
    state.nextRoamShiftAt = elapsed + 8.5;
    return;
  }

  const durations: Record<Exclude<AvatarAction, 'walk'>, number> = {
    dance: 6.8,
    wave: 3.2,
    spin: 2.2,
  };

  // Stop walking in place cleanly when starting a dance/wave/spin emote
  state.roamTargetX = state.currentX;
  state.roamTargetZ = state.currentZ;
  state.activeEmote = {
    kind: action,
    startedAt: elapsed,
    durationSec: durations[action],
    startYaw: state.currentYaw,
  };
}

/**
 * Pure-logic sentient agent & full-body animation choreographer:
 * - Real bipedal walking locomotion around the sanctuary stage
 * - Joyful interactive & lively emotes (dance, wave, spin)
 * - Curiosity gaze, natural breathing, and expressive speech gestures
 */
export function stepAutonomousAgent(
  state: AutonomousAgentState,
  input: AgentContextInput,
): AgentPoseTargets {
  const {
    elapsed,
    dt,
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

  const safeDt = clamp(dt || 0.016, 0.001, 0.05);
  const h = clamp(modelHeight || 1.45, 0.55, 2.2);

  // Expire completed emote cleanly
  if (state.activeEmote && elapsed >= state.activeEmote.startedAt + state.activeEmote.durationSec) {
    state.activeEmote = null;
  }

  // Periodically pick a new autonomous gaze point
  if (elapsed >= state.nextGazeShiftAt) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    const [r3, s3] = nextPseudoRandom(s2);
    const [r4, s4] = nextPseudoRandom(s3);
    state.seed = s4;

    if (r1 < 0.45) {
      state.gazeTargetX = (r2 - 0.5) * 0.24;
      state.gazeTargetY = (r3 - 0.45) * 0.14;
      state.curiosityRoll = (r2 - 0.5) * 0.08;
    } else {
      state.gazeTargetX = (r2 - 0.5) * 1.1;
      state.gazeTargetY = (r3 - 0.42) * 0.48;
      state.curiosityRoll = (r2 - 0.5) * 0.12;
    }
    state.nextGazeShiftAt = elapsed + 2.2 + r4 * 3.0;
  }

  // Autonomous stage stroll when idle (not speaking, thinking, or emoting)
  if (!state.activeEmote && !isSpeaking && !isThinking && elapsed >= state.nextRoamShiftAt) {
    const [rDelay, sNext] = nextPseudoRandom(state.seed);
    state.seed = sNext;
    pickWalkDestination(state, h);
    state.nextRoamShiftAt = elapsed + 7.5 + rDelay * 5.5;
  }

  // --- 1. REAL BIPEDAL WALKING LOCOMOTION ---
  const dx = state.roamTargetX - state.currentX;
  const dz = state.roamTargetZ - state.currentZ;
  const distToTarget = Math.hypot(dx, dz);
  const shouldWalk = !state.activeEmote && distToTarget > 0.035 * h;

  const targetWalkBlend = shouldWalk ? 1 : 0;
  state.walkBlend += (targetWalkBlend - state.walkBlend) * (1 - Math.exp(-7 * safeDt));

  if (shouldWalk) {
    // World heading yaw (0 = +Z toward camera, +PI/2 = +X viewer right)
    const walkHeading = Math.atan2(dx, dz);
    state.currentYaw = lerpAngle(state.currentYaw, walkHeading, 1 - Math.exp(-5.5 * safeDt));

    const speed = 0.36 * h; // graceful anime stroll speed
    const stepDist = Math.min(distToTarget, speed * safeDt);
    state.currentX += (dx / distToTarget) * stepDist;
    state.currentZ += (dz / distToTarget) * stepDist;
    state.walkPhase += safeDt * 6.4; // crisp, cute step cadence
  } else if (state.walkBlend > 0.01) {
    state.walkPhase += safeDt * 3.2 * state.walkBlend;
  }

  // --- 2. DETERMINE ACTIVE ATTENTION / ACTION MODE ---
  if (state.activeEmote) {
    state.mode =
      state.activeEmote.kind === 'dance'
        ? 'dancing'
        : state.activeEmote.kind === 'wave'
          ? 'waving'
          : 'spinning';
  } else if (shouldWalk) {
    state.mode = 'walking';
  } else if (isGlancingAtCard) {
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

  // --- 3. BASE IDLE / SPEECH / GAZE CHOREOGRAPHY ---
  const breath = Math.sin(elapsed * 1.65);
  const weightShift = Math.sin(elapsed * 0.62);

  let lookX = state.gazeTargetX;
  let lookY = state.gazeTargetY;
  let desiredYaw = state.idleFacingYaw;
  let headRollRight = state.curiosityRoll;
  let rootY = Math.abs(Math.sin(elapsed * 1.24)) * 0.004 * h;

  let hipsRollRight = weightShift * 0.025;
  let spineYaw = weightShift * 0.035;
  let spinePitchDown = breath * 0.014;
  let spineRollRight = weightShift * 0.028;
  let chestPitchDown = breath * 0.02;

  const talkAmp = isSpeaking ? 0.55 + speechEnergy * 0.9 : isThinking ? 0.28 : 0.08;
  let leftArmLift = Math.max(0, Math.sin(elapsed * 2.1) * 0.16 * talkAmp);
  let rightArmLift = Math.max(0, Math.sin(elapsed * 2.45 + 1.8) * 0.22 * talkAmp);
  let leftArmForward = 0.07 + Math.sin(elapsed * 1.6 + 0.6) * 0.08 * talkAmp;
  let rightArmForward =
    0.08 + (isGlancingAtCard ? 0.16 : 0) + Math.sin(elapsed * 1.9 + 2.1) * 0.11 * talkAmp;
  let leftElbowBend = 0.2 + (isSpeaking ? 0.26 * speechEnergy : 0) + Math.sin(elapsed * 1.8) * 0.04;
  let rightElbowBend =
    0.22 +
    (isThinking ? 0.34 : isSpeaking ? 0.34 * speechEnergy : 0) +
    Math.cos(elapsed * 2.0) * 0.05;
  let leftForearmTilt = 0;
  let rightForearmTilt = 0;

  let leftLegForward = weightShift * 0.022;
  let rightLegForward = -weightShift * 0.022;
  let leftKneeBend = Math.max(0, -weightShift * 0.035);
  let rightKneeBend = Math.max(0, weightShift * 0.035);
  let leftFootPitch = 0;
  let rightFootPitch = 0;

  let emoteHappyBoost = 0;
  let emoteRelaxedBoost = 0;

  if (state.mode === 'inspect-card') {
    const positiveYaw = Math.abs(cardYaw || 0.24);
    lookX = 0.85;
    lookY = -0.04;
    desiredYaw = positiveYaw * 0.65;
    headRollRight = 0.065;
  } else if (state.mode === 'thinking') {
    lookX = 0.42 * Math.sin(elapsed * 0.75);
    lookY = 0.26 + Math.sin(elapsed * 1.1) * 0.06;
    headRollRight = 0.095 * Math.cos(elapsed * 0.55);
  } else if (state.mode === 'speaking') {
    const talkDrift = Math.sin(elapsed * 0.95) * 0.18;
    lookX = clamp(pointerAgeSec < 5 ? pointerX * 0.42 + talkDrift : talkDrift, -0.55, 0.55);
    lookY = clamp(pointerAgeSec < 5 ? pointerY * 0.22 : 0.04, -0.25, 0.28);
    desiredYaw = clamp(lookX * 0.22, -0.22, 0.22);
    headRollRight = Math.sin(elapsed * 1.85) * 0.06;
    spinePitchDown += 0.022 * speechEnergy;
  } else if (state.mode === 'engage-user') {
    lookX = clamp(pointerX * 0.88, -0.92, 0.92);
    lookY = clamp(pointerY * 0.44, -0.42, 0.44);
    desiredYaw = clamp(pointerX * 0.2 + state.idleFacingYaw * 0.35, -0.28, 0.28);
    headRollRight = clamp(pointerX * 0.06 + Math.sin(elapsed * 0.7) * 0.03, -0.1, 0.1);
  }

  // Smoothly turn back toward desiredYaw when not actively walking or spinning
  if (!shouldWalk && state.activeEmote?.kind !== 'spin') {
    state.currentYaw = lerpAngle(state.currentYaw, desiredYaw, 1 - Math.exp(-3.4 * safeDt));
  }

  // --- 4. BLEND IN REAL BIPEDAL WALKING GAIT ---
  if (state.walkBlend > 0.005) {
    const wb = state.walkBlend;
    const stride = Math.sin(state.walkPhase);
    const liftPhase = Math.cos(state.walkPhase);

    // Cute anime walking stride (left & right legs alternate cleanly)
    const walkLeftLeg = stride * 0.36;
    const walkRightLeg = -stride * 0.36;
    // Anatomical backward knee bend during leg swing
    const walkLeftKnee = Math.max(0, -liftPhase) * 0.44 + 0.05;
    const walkRightKnee = Math.max(0, liftPhase) * 0.44 + 0.05;
    const walkLeftFoot = -walkLeftKnee * 0.35;
    const walkRightFoot = -walkRightKnee * 0.35;

    // Counter-swinging arms
    const walkLeftArmF = -stride * 0.26 + 0.06;
    const walkRightArmF = stride * 0.26 + 0.06;
    const walkElbow = 0.28 + Math.abs(stride) * 0.1;

    // Bouncy vertical step bob & lively hip/shoulder sway
    const stepBob = Math.abs(Math.sin(state.walkPhase)) * 0.024 * h;

    leftLegForward = leftLegForward * (1 - wb) + walkLeftLeg * wb;
    rightLegForward = rightLegForward * (1 - wb) + walkRightLeg * wb;
    leftKneeBend = leftKneeBend * (1 - wb) + walkLeftKnee * wb;
    rightKneeBend = rightKneeBend * (1 - wb) + walkRightKnee * wb;
    leftFootPitch = leftFootPitch * (1 - wb) + walkLeftFoot * wb;
    rightFootPitch = rightFootPitch * (1 - wb) + walkRightFoot * wb;

    leftArmForward = leftArmForward * (1 - wb) + walkLeftArmF * wb;
    rightArmForward = rightArmForward * (1 - wb) + walkRightArmF * wb;
    leftArmLift = leftArmLift * (1 - wb) + 0.08 * wb;
    rightArmLift = rightArmLift * (1 - wb) + 0.08 * wb;
    leftElbowBend = leftElbowBend * (1 - wb) + walkElbow * wb;
    rightElbowBend = rightElbowBend * (1 - wb) + walkElbow * wb;

    rootY = rootY * (1 - wb) + stepBob * wb;
    hipsRollRight = hipsRollRight * (1 - wb) + stride * 0.065 * wb;
    spineYaw = spineYaw * (1 - wb) - stride * 0.09 * wb;
    spinePitchDown = spinePitchDown * (1 - wb) + 0.045 * wb;
    headRollRight = headRollRight * (1 - wb) - stride * 0.045 * wb;

    // Look curiously ahead in walking direction (or warmly glance back at viewer)
    lookX = clamp(Math.sin(state.currentYaw) * 0.75, -0.7, 0.7);
    lookY = 0.02;
  }

  // --- 5. JOYFUL FULL-BODY EMOTE CHOREOGRAPHY (DANCE / WAVE / SPIN) ---
  if (state.activeEmote) {
    const emoteAge = elapsed - state.activeEmote.startedAt;
    const progress = clamp(emoteAge / state.activeEmote.durationSec, 0, 1);
    // Smooth ease-in and ease-out envelope so emotes blend like butter
    const fadeIn = clamp(emoteAge / 0.35, 0, 1);
    const fadeOut = clamp((state.activeEmote.durationSec - emoteAge) / 0.45, 0, 1);
    const env = fadeIn * fadeIn * (3 - 2 * fadeIn) * (fadeOut * fadeOut * (3 - 2 * fadeOut));

    if (state.activeEmote.kind === 'dance') {
      // Rhythmic ~122 BPM joyful anime idol groove!
      const beat = emoteAge * 6.4;
      const halfBeat = beat * 0.5;
      const bounce = Math.abs(Math.sin(beat));
      const sway = Math.sin(halfBeat);

      rootY = bounce * 0.045 * h * env;
      hipsRollRight = sway * 0.14 * env;
      spineRollRight = -sway * 0.11 * env;
      spineYaw = Math.cos(halfBeat) * 0.16 * env;
      spinePitchDown = (0.04 + bounce * 0.04) * env;
      headRollRight = sway * 0.16 * env;

      // Rhythmic alternating knee bend & playful foot tap
      const kneePulse = (1 - bounce) * 0.24 * env;
      leftKneeBend = kneePulse + Math.max(0, sway) * 0.18 * env;
      rightKneeBend = kneePulse + Math.max(0, -sway) * 0.18 * env;
      leftLegForward = Math.max(0, sway) * 0.22 * env;
      rightLegForward = Math.max(0, -sway) * 0.22 * env;

      // Alternating upbeat anime idol arm waves
      leftArmLift = (0.62 + Math.max(0, Math.sin(beat)) * 0.68) * env;
      rightArmLift = (0.62 + Math.max(0, -Math.sin(beat)) * 0.68) * env;
      leftArmForward = (0.28 + Math.cos(halfBeat) * 0.18) * env;
      rightArmForward = (0.28 - Math.cos(halfBeat) * 0.18) * env;
      leftElbowBend = (0.65 + bounce * 0.22) * env;
      rightElbowBend = (0.65 + bounce * 0.22) * env;
      leftForearmTilt = Math.sin(beat) * 0.28 * env;
      rightForearmTilt = -Math.sin(beat) * 0.28 * env;

      lookX = sway * 0.25;
      lookY = 0.08 + bounce * 0.06;
      emoteHappyBoost = 0.62 * env;
      emoteRelaxedBoost = 0.26 * env;
    } else if (state.activeEmote.kind === 'wave') {
      // Adorable warm greeting wave with right arm raised & swaying!
      const waveOsc = Math.sin(emoteAge * 8.5);
      rightArmLift = 1.48 * env;
      rightArmForward = 0.34 * env;
      rightElbowBend = 0.72 * env;
      rightForearmTilt = waveOsc * 0.38 * env;

      leftArmLift = 0.14 * env;
      leftArmForward = 0.08 * env;
      leftElbowBend = 0.32 * env;

      hipsRollRight = -0.07 * env;
      spineRollRight = 0.06 * env;
      headRollRight = 0.13 * env + waveOsc * 0.03 * env;
      lookX = 0.05;
      lookY = 0.06;
      emoteHappyBoost = 0.58 * env;
      emoteRelaxedBoost = 0.22 * env;
    } else if (state.activeEmote.kind === 'spin') {
      // Silky cubic-in-out 360-degree anime twirl with floating arms!
      const eased =
        progress < 0.5
          ? 4 * progress * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      state.currentYaw = state.activeEmote.startYaw + eased * Math.PI * 2;

      leftArmLift = 0.88 * env;
      rightArmLift = 0.88 * env;
      leftArmForward = 0.12 * env;
      rightArmForward = 0.12 * env;
      leftElbowBend = 0.32 * env;
      rightElbowBend = 0.32 * env;
      rootY = Math.sin(progress * Math.PI) * 0.048 * h;
      leftKneeBend = 0.14 * env;
      rightKneeBend = 0.08 * env;
      headRollRight = 0.1 * env;
      emoteHappyBoost = 0.65 * env;
      emoteRelaxedBoost = 0.24 * env;
    }
  }

  // Playful head-touch bounce
  if (isHeadTouched) {
    headRollRight = 0.11 + Math.sin(elapsed * 13) * 0.09;
  }

  const speechNod = speechEnergy > 0.03 ? Math.sin(elapsed * 5.8) * 0.042 * speechEnergy : 0;
  const headYaw = clamp(lookX * 0.36 - state.currentYaw * 0.35, -0.42, 0.42);
  const headPitchDown = clamp(-lookY * 0.26 + speechNod, -0.26, 0.26);

  return {
    rootX: state.currentX,
    rootY,
    rootZ: state.currentZ,
    rootYaw: state.currentYaw,
    lookWorldX: lookX * 1.35,
    lookWorldY: lookY * 0.72,
    lookWorldZ: 2.4,
    headYaw,
    headPitchDown,
    headRollRight,
    hipsRollRight,
    spineYaw: clamp(spineYaw + headYaw * 0.22, -0.24, 0.24),
    spinePitchDown,
    spineRollRight,
    chestPitchDown,
    leftArmLift,
    rightArmLift,
    leftArmForward,
    rightArmForward,
    leftElbowBend,
    rightElbowBend,
    leftForearmTilt,
    rightForearmTilt,
    leftLegForward,
    rightLegForward,
    leftKneeBend,
    rightKneeBend,
    leftFootPitch,
    rightFootPitch,
    emoteHappyBoost,
    emoteRelaxedBoost,
  };
}
