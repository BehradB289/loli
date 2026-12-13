import type { AgentLiveStatus, AvatarAction } from '../types/presenter';

export type AgentAttentionMode =
  | 'explore'
  | 'walking'
  | 'engage-user'
  | 'inspect-card'
  | 'thinking'
  | 'speaking'
  | 'dancing'
  | 'waving'
  | 'spinning'
  | 'bowing'
  | 'jumping'
  | 'catposing'
  | 'stretching';

export type EmoteAction = Exclude<AvatarAction, 'walk'>;

export interface ActiveEmote {
  kind: EmoteAction;
  startedAt: number;
  durationSec: number;
  startYaw: number;
  isAutonomous: boolean;
}

export interface AutonomousAgentState {
  mode: AgentAttentionMode;
  nextGazeShiftAt: number;
  nextDecisionAt: number;
  gazeTargetX: number;
  gazeTargetY: number;
  /** True when Luna is currently locking attentive eye contact onto the monitor/camera. */
  isHoldingMonitorGaze: boolean;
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
  lastAutoAction: AvatarAction | null;
  lastDecisionAutonomous: boolean;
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
  /** Whether Luna's autonomous smart decision engine is active (default: true). */
  autonomousMode?: boolean;
  /** Whether the right-side ShowcaseCard is currently expanded (affects free roam stage bounds). */
  isShowcaseOpen?: boolean;
  /** Live world camera position so Luna makes genuine direct eye contact with the monitor. */
  cameraX?: number;
  cameraY?: number;
  cameraZ?: number;
  /** World Y coordinate of Luna's head for accurate vertical monitor eye-contact pitch. */
  headBaseY?: number;
}

export interface AgentPoseTargets {
  rootX: number;
  rootY: number;
  rootZ: number;
  rootYaw: number;
  lookWorldX: number;
  lookWorldY: number;
  lookWorldZ: number;
  /** Blend factor [0..1] indicating how strongly Luna's pupils lock directly onto the monitor/camera lens. */
  eyeContactStrength: number;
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
  /** Extra playful forearm tilt (used for wave/dance/catpose rhythm). */
  leftForearmTilt: number;
  rightForearmTilt: number;
  /** Full bipedal walking & dance leg kinematics (positive legForward = forward, kneeBend = backward). */
  leftLegForward: number;
  rightLegForward: number;
  leftKneeBend: number;
  rightKneeBend: number;
  leftFootPitch: number;
  rightFootPitch: number;
  /** Additional cheerful smile/relax boost during emotes. */
  emoteHappyBoost: number;
  emoteRelaxedBoost: number;
  /** Live Persian status summary for the smart side panel. */
  liveStatus: AgentLiveStatus;
}

const EMOTE_DURATIONS: Record<EmoteAction, number> = {
  dance: 6.4,
  wave: 3.2,
  spin: 2.2,
  bow: 3.0,
  jump: 2.4,
  catpose: 4.2,
  stretch: 4.4,
};

const MODE_LABELS_FA: Record<AgentAttentionMode, string> = {
  explore: 'نگاه به شما',
  walking: 'قدم زدن روی صحنه',
  'engage-user': 'ارتباط چشمی',
  'inspect-card': 'نگاه به معرفی',
  thinking: 'در حال فکر کردن',
  speaking: 'در حال گفتگو',
  dancing: 'رقص شاد',
  waving: 'سلام گرم',
  spinning: 'چرخیدن شاد',
  bowing: 'تعظیم محترمانه',
  jumping: 'پرش خوشحال',
  catposing: 'ژست گربه‌ای',
  stretching: 'کشش و ریلکس',
};

const EMOTE_TO_MODE: Record<EmoteAction, AgentAttentionMode> = {
  dance: 'dancing',
  wave: 'waving',
  spin: 'spinning',
  bow: 'bowing',
  jump: 'jumping',
  catpose: 'catposing',
  stretch: 'stretching',
};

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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function createAutonomousAgentState(initialSeed = 42197): AutonomousAgentState {
  return {
    mode: 'explore',
    nextGazeShiftAt: 2.8,
    nextDecisionAt: 6.2,
    gazeTargetX: 0,
    gazeTargetY: 0,
    isHoldingMonitorGaze: true,
    currentX: 0,
    currentZ: 0,
    currentYaw: 0,
    roamTargetX: 0,
    roamTargetZ: 0,
    idleFacingYaw: 0,
    walkPhase: 0,
    walkBlend: 0,
    curiosityRoll: 0,
    activeEmote: null,
    lastAutoAction: null,
    lastDecisionAutonomous: false,
    seed: initialSeed >>> 0,
  };
}

/** Pick a scenic destination on the sanctuary dais; uses full width when ShowcaseCard is collapsed. */
function pickWalkDestination(
  state: AutonomousAgentState,
  modelHeight: number,
  isShowcaseOpen: boolean,
): void {
  const h = clamp(modelHeight || 1.45, 0.55, 2.2);
  const minX = -0.6 * h;
  const maxX = isShowcaseOpen ? 0.22 * h : 0.6 * h;
  const minZ = -0.32 * h;
  const maxZ = 0.34 * h;

  let bestX = state.currentX;
  let bestZ = state.currentZ;

  for (let attempt = 0; attempt < 5; attempt++) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    state.seed = s2;

    const candX = minX + r1 * (maxX - minX);
    const candZ = minZ + r2 * (maxZ - minZ);
    const dist = Math.hypot(candX - state.currentX, candZ - state.currentZ);
    bestX = candX;
    bestZ = candZ;
    if (dist >= 0.3 * h) break;
  }

  state.roamTargetX = clamp(bestX, minX, maxX);
  state.roamTargetZ = clamp(bestZ, minZ, maxZ);
  // On arrival, face warmly toward the monitor/camera at (0, camZ)
  state.idleFacingYaw = clamp(Math.atan2(-state.roamTargetX, 2.8 - state.roamTargetZ), -0.38, 0.38);
}

/** Choose Luna's next self-directed action intelligently, avoiding back-to-back repeats. */
function pickAutonomousDecision(state: AutonomousAgentState): AvatarAction {
  const weightedPool: ReadonlyArray<{ action: AvatarAction; weight: number }> = [
    { action: 'walk', weight: 32 },
    { action: 'catpose', weight: 15 },
    { action: 'wave', weight: 13 },
    { action: 'dance', weight: 11 },
    { action: 'jump', weight: 9 },
    { action: 'bow', weight: 7 },
    { action: 'stretch', weight: 7 },
    { action: 'spin', weight: 6 },
  ];

  const eligible = weightedPool.filter((entry) => entry.action !== state.lastAutoAction);
  const totalWeight = eligible.reduce((sum, e) => sum + e.weight, 0);
  const [r, nextSeed] = nextPseudoRandom(state.seed);
  state.seed = nextSeed;

  let cursor = r * totalWeight;
  for (const entry of eligible) {
    cursor -= entry.weight;
    if (cursor <= 0) {
      return entry.action;
    }
  }
  return 'walk';
}

/** Trigger an interactive or autonomous full-body stage action. */
export function triggerAgentAction(
  state: AutonomousAgentState,
  action: AvatarAction,
  elapsed: number,
  modelHeight: number,
  options?: { isAutonomous?: boolean; isShowcaseOpen?: boolean },
): void {
  const isAutonomous = Boolean(options?.isAutonomous);
  const isShowcaseOpen = options?.isShowcaseOpen ?? true;
  state.lastDecisionAutonomous = isAutonomous;

  if (isAutonomous) {
    state.lastAutoAction = action;
  }

  if (action === 'walk') {
    state.activeEmote = null;
    pickWalkDestination(state, modelHeight, isShowcaseOpen);
    state.nextDecisionAt = elapsed + 8.5;
    return;
  }

  // Stop walking cleanly in place when starting an expressive emote
  state.roamTargetX = state.currentX;
  state.roamTargetZ = state.currentZ;
  state.isHoldingMonitorGaze = true;
  state.activeEmote = {
    kind: action,
    startedAt: elapsed,
    durationSec: EMOTE_DURATIONS[action],
    startYaw: state.currentYaw,
    isAutonomous,
  };
  state.nextDecisionAt = elapsed + EMOTE_DURATIONS[action] + 5.8;
}

/** Detect natural Persian action requests inside chat messages so Luna reacts physically too. */
export function detectPersianActionIntent(message: string): AvatarAction | null {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return null;

  if (/رقص|برقص|دنس|قر بده|بزن برقص/.test(normalized)) return 'dance';
  if (/قدم بزن|راه برو|بگرد|بچرخ تو محیط|بیا جلو|برو کنار/.test(normalized)) return 'walk';
  if (/ژست گربه|گربه\s?ای|میو|پنجول|پت/.test(normalized)) return 'catpose';
  if (/بپر|پرش|خوشحالی کن|هورا/.test(normalized)) return 'jump';
  if (/تعظیم|احترام|خوشامد/.test(normalized)) return 'bow';
  if (/کشش|ریلکس|نرمش|خستگی/.test(normalized)) return 'stretch';
  if (/بچرخ|چرخ بزن|دور بزن|۳۶۰|360/.test(normalized)) return 'spin';
  if (/دست تکون|بای\s?بای|خداحافظ|سلام کن/.test(normalized)) return 'wave';
  return null;
}

/**
 * Pure-logic sentient agent & full-body animation choreographer:
 * - Strong, warm monitor/viewer eye contact locked onto live camera coordinates
 * - Smart autonomous decision engine (chooses where to walk & which animation to perform)
 * - 8 expressive full-body animations (walk, dance, wave, spin, bow, jump, catpose, stretch)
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
    autonomousMode = true,
    isShowcaseOpen = true,
    cameraX = 0,
    cameraY,
    cameraZ = 3.0,
    headBaseY,
  } = input;

  const safeDt = clamp(dt || 0.016, 0.001, 0.05);
  const h = clamp(modelHeight || 1.45, 0.55, 2.2);

  // Direction from Luna's current stage position straight toward the live monitor/camera lens
  const toCamX = cameraX - state.currentX;
  const toCamZ = Math.max(0.8, cameraZ - state.currentZ);
  const monitorFacingYaw = clamp(Math.atan2(toCamX, toCamZ), -0.52, 0.52);
  const verticalEyeOffset =
    typeof cameraY === 'number' && typeof headBaseY === 'number'
      ? clamp((cameraY - headBaseY) * 0.45, -0.22, 0.22)
      : 0;

  // Expire completed emote cleanly and return warmly to monitor eye contact
  if (state.activeEmote && elapsed >= state.activeEmote.startedAt + state.activeEmote.durationSec) {
    state.activeEmote = null;
    state.isHoldingMonitorGaze = true;
    state.idleFacingYaw = monitorFacingYaw;
  }

  // Periodically refresh subtle natural gaze micro-saccades (85% dead-center monitor eye contact!)
  if (elapsed >= state.nextGazeShiftAt) {
    const [r1, s1] = nextPseudoRandom(state.seed);
    const [r2, s2] = nextPseudoRandom(s1);
    const [r3, s3] = nextPseudoRandom(s2);
    const [r4, s4] = nextPseudoRandom(s3);
    state.seed = s4;

    if (r1 < 0.85) {
      // Attentive dead-center monitor eye contact with ultra-subtle symmetric living micro-saccades
      state.isHoldingMonitorGaze = true;
      state.gazeTargetX = (r2 - 0.5) * 0.03;
      state.gazeTargetY = (r3 - 0.5) * 0.03;
      state.curiosityRoll = (r2 - 0.5) * 0.05;
      state.nextGazeShiftAt = elapsed + 3.0 + r4 * 3.0;
    } else {
      // Brief curious glance around the sanctuary, then quickly back to the viewer
      state.isHoldingMonitorGaze = false;
      state.gazeTargetX = (r2 - 0.5) * 0.65;
      state.gazeTargetY = (r3 - 0.45) * 0.28;
      state.curiosityRoll = (r2 - 0.5) * 0.09;
      state.nextGazeShiftAt = elapsed + 1.3 + r4 * 1.0;
    }
  }

  // --- 1. REAL BIPEDAL WALKING LOCOMOTION ---
  const dx = state.roamTargetX - state.currentX;
  const dz = state.roamTargetZ - state.currentZ;
  const distToTarget = Math.hypot(dx, dz);
  const shouldWalk = !state.activeEmote && distToTarget > 0.035 * h;

  // --- 2. SMART AUTONOMOUS DECISION ENGINE ---
  if (
    autonomousMode &&
    !state.activeEmote &&
    !shouldWalk &&
    !isSpeaking &&
    !isThinking &&
    !isGlancingAtCard &&
    elapsed >= state.nextDecisionAt
  ) {
    const chosenAction = pickAutonomousDecision(state);
    const [rDelay, sNext] = nextPseudoRandom(state.seed);
    state.seed = sNext;
    triggerAgentAction(state, chosenAction, elapsed, h, {
      isAutonomous: true,
      isShowcaseOpen,
    });
    if (chosenAction === 'walk') {
      state.nextDecisionAt = elapsed + 7.2 + rDelay * 4.2;
    } else {
      state.nextDecisionAt = elapsed + EMOTE_DURATIONS[chosenAction] + 5.2 + rDelay * 4.5;
    }
  }

  // Re-evaluate walking after potential autonomous decision
  const postDx = state.roamTargetX - state.currentX;
  const postDz = state.roamTargetZ - state.currentZ;
  const postDist = Math.hypot(postDx, postDz);
  const isWalkingNow = !state.activeEmote && postDist > 0.035 * h;

  const targetWalkBlend = isWalkingNow ? 1 : 0;
  state.walkBlend += (targetWalkBlend - state.walkBlend) * (1 - Math.exp(-7 * safeDt));

  if (isWalkingNow) {
    const walkHeading = Math.atan2(postDx, postDz);
    state.currentYaw = lerpAngle(state.currentYaw, walkHeading, 1 - Math.exp(-5.5 * safeDt));

    const speed = 0.36 * h;
    const stepDist = Math.min(postDist, speed * safeDt);
    state.currentX += (postDx / postDist) * stepDist;
    state.currentZ += (postDz / postDist) * stepDist;
    state.walkPhase += safeDt * 6.4;
  } else if (state.walkBlend > 0.01) {
    state.walkPhase += safeDt * 3.2 * state.walkBlend;
  }

  // --- 3. DETERMINE ACTIVE ATTENTION / ACTION MODE ---
  if (state.activeEmote) {
    state.mode = EMOTE_TO_MODE[state.activeEmote.kind];
  } else if (isWalkingNow) {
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

  // --- 4. BASE IDLE / SPEECH / MONITOR EYE-CONTACT CHOREOGRAPHY ---
  const breath = Math.sin(elapsed * 1.65);
  const weightShift = Math.sin(elapsed * 0.62);

  let lookX = state.gazeTargetX;
  let lookY = state.gazeTargetY + verticalEyeOffset;
  let eyeContactStrength = state.isHoldingMonitorGaze ? 0.94 : 0.25;
  let desiredYaw = monitorFacingYaw;
  let headRollRight = state.curiosityRoll;
  let rootY = Math.abs(Math.sin(elapsed * 1.24)) * 0.004 * h;

  let hipsRollRight = weightShift * 0.025;
  let spineYaw = weightShift * 0.032;
  let spinePitchDown = breath * 0.014;
  let spineRollRight = weightShift * 0.025;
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
    eyeContactStrength = 0.08;
    desiredYaw = positiveYaw * 0.65;
    headRollRight = 0.065;
  } else if (state.mode === 'thinking') {
    lookX = 0.26 * Math.sin(elapsed * 0.75);
    lookY = 0.18 + Math.sin(elapsed * 1.1) * 0.05;
    eyeContactStrength = 0.48;
    desiredYaw = monitorFacingYaw;
    headRollRight = 0.095 * Math.cos(elapsed * 0.55);
  } else if (state.mode === 'speaking') {
    // High-presence presenter eye contact directly with the viewer on the monitor
    const talkDrift = Math.sin(elapsed * 0.85) * 0.07;
    lookX = clamp(pointerAgeSec < 5 ? pointerX * 0.24 + talkDrift : talkDrift, -0.32, 0.32);
    lookY = clamp(pointerAgeSec < 5 ? pointerY * 0.14 + verticalEyeOffset : verticalEyeOffset, -0.2, 0.22);
    eyeContactStrength = 0.96;
    desiredYaw = clamp(monitorFacingYaw + lookX * 0.16, -0.42, 0.42);
    headRollRight = Math.sin(elapsed * 1.85) * 0.055;
    spinePitchDown += 0.022 * speechEnergy;
  } else if (state.mode === 'engage-user') {
    // Blend pointer tracking with strong center-monitor eye connection
    lookX = clamp(pointerX * 0.58, -0.68, 0.68);
    lookY = clamp(pointerY * 0.34 + verticalEyeOffset, -0.34, 0.36);
    eyeContactStrength = 0.86;
    desiredYaw = clamp(monitorFacingYaw + pointerX * 0.16, -0.42, 0.42);
    headRollRight = clamp(pointerX * 0.055 + Math.sin(elapsed * 0.7) * 0.025, -0.09, 0.09);
  }

  // Smoothly turn back toward monitorFacingYaw when not actively walking or spinning
  if (!isWalkingNow && state.activeEmote?.kind !== 'spin') {
    state.currentYaw = lerpAngle(state.currentYaw, desiredYaw, 1 - Math.exp(-3.8 * safeDt));
  }

  // --- 5. BLEND IN REAL BIPEDAL WALKING GAIT ---
  if (state.walkBlend > 0.005) {
    const wb = state.walkBlend;
    const stride = Math.sin(state.walkPhase);
    const liftPhase = Math.cos(state.walkPhase);

    const walkLeftLeg = stride * 0.36;
    const walkRightLeg = -stride * 0.36;
    const walkLeftKnee = Math.max(0, -liftPhase) * 0.44 + 0.05;
    const walkRightKnee = Math.max(0, liftPhase) * 0.44 + 0.05;
    const walkLeftFoot = -walkLeftKnee * 0.35;
    const walkRightFoot = -walkRightKnee * 0.35;

    const walkLeftArmF = -stride * 0.26 + 0.06;
    const walkRightArmF = stride * 0.26 + 0.06;
    const walkElbow = 0.28 + Math.abs(stride) * 0.1;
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

    // While strolling across the sanctuary, glance warmly toward the monitor/viewer like a live host!
    lookX = clamp(toCamX * 0.25, -0.35, 0.35);
    lookY = verticalEyeOffset + 0.02;
    eyeContactStrength = 0.68;
  }

  // --- 6. RICH 7-EMOTE FULL-BODY CHOREOGRAPHY ---
  if (state.activeEmote) {
    const emoteAge = elapsed - state.activeEmote.startedAt;
    const progress = clamp(emoteAge / state.activeEmote.durationSec, 0, 1);
    const fadeIn = smoothstep(0, 0.35, emoteAge);
    const fadeOut = smoothstep(0, 0.45, state.activeEmote.durationSec - emoteAge);
    const env = fadeIn * fadeOut;

    if (state.activeEmote.kind === 'dance') {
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

      const kneePulse = (1 - bounce) * 0.24 * env;
      leftKneeBend = kneePulse + Math.max(0, sway) * 0.18 * env;
      rightKneeBend = kneePulse + Math.max(0, -sway) * 0.18 * env;
      leftLegForward = Math.max(0, sway) * 0.22 * env;
      rightLegForward = Math.max(0, -sway) * 0.22 * env;

      leftArmLift = (0.62 + Math.max(0, Math.sin(beat)) * 0.68) * env;
      rightArmLift = (0.62 + Math.max(0, -Math.sin(beat)) * 0.68) * env;
      leftArmForward = (0.28 + Math.cos(halfBeat) * 0.18) * env;
      rightArmForward = (0.28 - Math.cos(halfBeat) * 0.18) * env;
      leftElbowBend = (0.65 + bounce * 0.22) * env;
      rightElbowBend = (0.65 + bounce * 0.22) * env;
      leftForearmTilt = Math.sin(beat) * 0.28 * env;
      rightForearmTilt = -Math.sin(beat) * 0.28 * env;

      lookX = sway * 0.1;
      lookY = verticalEyeOffset + 0.04;
      eyeContactStrength = 0.96;
      emoteHappyBoost = 0.62 * env;
      emoteRelaxedBoost = 0.26 * env;
    } else if (state.activeEmote.kind === 'wave') {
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
      lookX = 0.02;
      lookY = verticalEyeOffset + 0.03;
      eyeContactStrength = 0.98;
      emoteHappyBoost = 0.58 * env;
      emoteRelaxedBoost = 0.22 * env;
    } else if (state.activeEmote.kind === 'spin') {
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
      eyeContactStrength = progress > 0.7 ? 0.92 : 0.35;
      emoteHappyBoost = 0.65 * env;
      emoteRelaxedBoost = 0.24 * env;
    } else if (state.activeEmote.kind === 'bow') {
      // Graceful Japanese/Persian anime presenter bow & warm eye-contact return
      const bowCurve = Math.sin(progress * Math.PI);
      const bowDepth = bowCurve * bowCurve;

      spinePitchDown = 0.34 * bowDepth;
      chestPitchDown = 0.24 * bowDepth;
      headRollRight = 0.03 * env;

      // Tuck arms politely softly near waist/front during bow
      leftArmLift = 0.06 * env;
      rightArmLift = 0.06 * env;
      leftArmForward = 0.22 * bowDepth;
      rightArmForward = 0.22 * bowDepth;
      leftElbowBend = 0.55 * bowDepth + 0.18 * env;
      rightElbowBend = 0.55 * bowDepth + 0.18 * env;

      leftKneeBend = 0.08 * bowDepth;
      rightKneeBend = 0.08 * bowDepth;
      rootY = -0.014 * h * bowDepth;

      lookX = 0;
      lookY = verticalEyeOffset - 0.12 * bowDepth;
      eyeContactStrength = 0.95 - bowDepth * 0.45;
      emoteHappyBoost = 0.42 * env;
      emoteRelaxedBoost = 0.32 * env;
    } else if (state.activeEmote.kind === 'jump') {
      // Energetic joyful anime double-hop with knee crouch anticipation & V-arms celebration!
      const hopPhase = (progress * 2) % 1; // 2 joyful hops
      let jumpY = 0;
      let crouch = 0;
      let airLift = 0;

      if (hopPhase < 0.22) {
        // Anticipation squash
        const t = smoothstep(0, 0.22, hopPhase);
        crouch = Math.sin(t * Math.PI * 0.5);
        jumpY = -0.042 * h * crouch;
      } else if (hopPhase < 0.78) {
        // Parabolic airborne hop arc!
        const t = (hopPhase - 0.22) / 0.56;
        airLift = Math.sin(t * Math.PI);
        jumpY = airLift * 0.18 * h;
      } else {
        // Soft springy landing absorption
        const t = (hopPhase - 0.78) / 0.22;
        crouch = Math.sin((1 - t) * Math.PI * 0.5) * 0.75;
        jumpY = -0.032 * h * crouch;
      }

      rootY = jumpY * env;
      leftKneeBend = (crouch * 0.48 + airLift * 0.36) * env;
      rightKneeBend = (crouch * 0.48 + airLift * 0.28) * env;
      leftLegForward = (crouch * 0.22 + airLift * 0.14) * env;
      rightLegForward = (crouch * 0.22 - airLift * 0.06) * env;
      leftFootPitch = -airLift * 0.25 * env;
      rightFootPitch = -airLift * 0.25 * env;

      // Cheerful V-celebration arm raise on liftoff
      leftArmLift = (0.35 + airLift * 1.18) * env;
      rightArmLift = (0.35 + airLift * 1.18) * env;
      leftArmForward = (0.18 + airLift * 0.22) * env;
      rightArmForward = (0.18 + airLift * 0.22) * env;
      leftElbowBend = (0.42 - airLift * 0.18) * env;
      rightElbowBend = (0.42 - airLift * 0.18) * env;

      spinePitchDown = (crouch * 0.12 - airLift * 0.08) * env;
      headRollRight = Math.sin(progress * Math.PI * 4) * 0.09 * env;
      lookX = 0;
      lookY = verticalEyeOffset + 0.04;
      eyeContactStrength = 0.98;
      emoteHappyBoost = 0.68 * env;
      emoteRelaxedBoost = 0.24 * env;
    } else if (state.activeEmote.kind === 'catpose') {
      // Adorable signature cat-girl neko-paw pose! Both paws tucked cute near chest/cheeks
      const pawBob = Math.sin(emoteAge * 5.2);
      const sway = Math.sin(emoteAge * 2.6);

      leftArmLift = (0.58 + pawBob * 0.08) * env;
      rightArmLift = (0.62 - pawBob * 0.08) * env;
      leftArmForward = (0.64 + pawBob * 0.06) * env;
      rightArmForward = (0.64 - pawBob * 0.06) * env;
      leftElbowBend = (1.18 + pawBob * 0.1) * env;
      rightElbowBend = (1.18 - pawBob * 0.1) * env;
      leftForearmTilt = (0.28 + pawBob * 0.16) * env;
      rightForearmTilt = (0.28 - pawBob * 0.16) * env;

      hipsRollRight = sway * 0.11 * env;
      spineRollRight = -sway * 0.08 * env;
      spinePitchDown = 0.05 * env;
      headRollRight = (0.16 + sway * 0.06) * env;
      leftKneeBend = (0.08 + Math.max(0, sway) * 0.1) * env;
      rightKneeBend = (0.08 + Math.max(0, -sway) * 0.1) * env;
      rootY = Math.abs(pawBob) * 0.014 * h * env;

      lookX = 0;
      lookY = verticalEyeOffset + 0.03;
      eyeContactStrength = 1.0;
      emoteHappyBoost = 0.66 * env;
      emoteRelaxedBoost = 0.3 * env;
    } else if (state.activeEmote.kind === 'stretch') {
      // Cozy graceful overhead stretch & happy relaxed exhale
      const reach = Math.sin(progress * Math.PI);
      const stretchPeak = Math.pow(reach, 0.75);
      const sway = Math.sin(emoteAge * 1.9);

      leftArmLift = 1.56 * stretchPeak * env;
      rightArmLift = 1.56 * stretchPeak * env;
      leftArmForward = 0.16 * stretchPeak * env;
      rightArmForward = 0.16 * stretchPeak * env;
      leftElbowBend = (0.28 - 0.14 * stretchPeak) * env;
      rightElbowBend = (0.28 - 0.14 * stretchPeak) * env;
      leftForearmTilt = -0.14 * stretchPeak * env;
      rightForearmTilt = -0.14 * stretchPeak * env;

      // Gentle chest lift / light upper-back arch
      spinePitchDown = -0.1 * stretchPeak * env;
      chestPitchDown = -0.12 * stretchPeak * env;
      spineRollRight = sway * 0.07 * stretchPeak * env;
      hipsRollRight = -sway * 0.05 * stretchPeak * env;
      headRollRight = sway * 0.1 * env;
      rootY = 0.022 * h * stretchPeak * env;

      lookX = sway * 0.08;
      lookY = verticalEyeOffset + 0.08 * stretchPeak;
      eyeContactStrength = 0.88;
      emoteHappyBoost = 0.32 * env;
      emoteRelaxedBoost = 0.42 * env;
    }
  }

  // Playful head-touch bounce
  if (isHeadTouched) {
    headRollRight = 0.11 + Math.sin(elapsed * 13) * 0.09;
    eyeContactStrength = 0.98;
  }

  // Exact closed-form head & spine yaw so (rootYaw + spineYaw + headYaw) points dead-center at monitorFacingYaw
  // with zero leftward bias or double-counting!
  const finalSpineYaw =
    eyeContactStrength >= 0.7
      ? clamp(spineYaw, -0.22, 0.22)
      : clamp(spineYaw + clamp(lookX * 0.36, -0.44, 0.44) * 0.18, -0.24, 0.24);

  const exactHeadYawToMonitor = clamp(
    monitorFacingYaw - state.currentYaw - finalSpineYaw,
    -0.46,
    0.46,
  );
  const freeHeadYaw = clamp(lookX * 0.36, -0.44, 0.44);
  const headYaw = clamp(
    exactHeadYawToMonitor * eyeContactStrength +
      freeHeadYaw * (1 - eyeContactStrength) +
      (state.mode === 'engage-user' ? clamp(pointerX * 0.18, -0.22, 0.22) : 0),
    -0.46,
    0.46,
  );

  const speechNod = speechEnergy > 0.03 ? Math.sin(elapsed * 5.8) * 0.042 * speechEnergy : 0;
  const headPitchDown = clamp(-lookY * 0.26 + speechNod, -0.26, 0.26);

  const activeAction: AvatarAction | null = state.activeEmote
    ? state.activeEmote.kind
    : isWalkingNow
      ? 'walk'
      : null;

  return {
    rootX: state.currentX,
    rootY,
    rootZ: state.currentZ,
    rootYaw: state.currentYaw,
    lookWorldX: lookX * 1.35,
    lookWorldY: lookY * 0.72,
    lookWorldZ: 2.4,
    eyeContactStrength,
    headYaw,
    headPitchDown,
    headRollRight,
    hipsRollRight,
    spineYaw: finalSpineYaw,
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
    liveStatus: {
      mode: state.mode,
      activeAction,
      labelFa: MODE_LABELS_FA[state.mode],
      isAutonomousDecision: state.lastDecisionAutonomous && activeAction !== null,
    },
  };
}
