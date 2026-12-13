export interface ExpressionLookupResult {
  aa: string[];
  oh: string[];
  ou: string[];
  ee: string[];
  ih: string[];
  blinkLeft: string[];
  blinkRight: string[];
  happy: string[];
  relaxed: string[];
}

export interface VrmAxisParity {
  /** +1 for VRM 1.0 (faces +Z locally), -1 for VRM 0.x (faces -Z locally, rotated 180° on root). */
  forwardSign: 1 | -1;
  /** Multiply desired downward head/neck pitch by this value. */
  pitchDownSign: 1 | -1;
  /** Multiply desired screen-clockwise head roll (tilting head toward viewer's right) by this value. */
  rollRightSign: 1 | -1;
  /** Multiply desired forward arm swing (rotation.x) by this value. */
  armForwardSign: 1 | -1;
  /** Anatomical forward elbow bend sign for left lower arm (rotation.y). */
  elbowForwardLeft: -1;
  /** Anatomical forward elbow bend sign for right lower arm (rotation.y). */
  elbowForwardRight: 1;
}

export const EXPRESSION_CANDIDATES: Record<keyof ExpressionLookupResult, string[]> = {
  aa: ['aa', 'A', 'a', 'Fcl_MTH_A', 'vrc.v_aa', 'mouthOpen'],
  oh: ['oh', 'O', 'o', 'Fcl_MTH_O', 'vrc.v_oh'],
  ou: ['ou', 'U', 'u', 'Fcl_MTH_U', 'vrc.v_ou'],
  ee: ['ee', 'E', 'e', 'Fcl_MTH_E', 'vrc.v_ee'],
  ih: ['ih', 'I', 'i', 'Fcl_MTH_I', 'vrc.v_ih'],
  blinkLeft: ['blinkLeft', 'Blink_L', 'Fcl_EYE_Close_L', 'blink', 'Blink', 'Fcl_EYE_Close'],
  blinkRight: ['blinkRight', 'Blink_R', 'Fcl_EYE_Close_R', 'blink', 'Blink', 'Fcl_EYE_Close'],
  happy: ['happy', 'Joy', 'joy', 'Fcl_ALL_Joy', 'smile'],
  relaxed: ['relaxed', 'Fun', 'fun', 'Fcl_ALL_Fun'],
};

export const RAW_BONE_CANDIDATES = {
  hips: ['J_Bip_C_Hips', 'Hips', 'hips', 'mixamorigHips'],
  head: ['J_Bip_C_Head', 'Head', 'head', 'mixamorigHead'],
  neck: ['J_Bip_C_Neck', 'Neck', 'neck', 'mixamorigNeck'],
  chest: ['J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'Chest', 'chest', 'UpperChest'],
  spine: ['J_Bip_C_Spine', 'Spine', 'spine'],
  leftShoulder: ['J_Bip_L_Shoulder', 'LeftShoulder', 'leftShoulder'],
  rightShoulder: ['J_Bip_R_Shoulder', 'RightShoulder', 'rightShoulder'],
  leftUpperArm: ['J_Bip_L_UpperArm', 'LeftUpperArm', 'leftUpperArm', 'UpperArm_L'],
  rightUpperArm: ['J_Bip_R_UpperArm', 'RightUpperArm', 'rightUpperArm', 'UpperArm_R'],
  leftLowerArm: ['J_Bip_L_LowerArm', 'LeftLowerArm', 'leftLowerArm', 'LowerArm_L'],
  rightLowerArm: ['J_Bip_R_LowerArm', 'RightLowerArm', 'rightLowerArm', 'LowerArm_R'],
  leftHand: ['J_Bip_L_Hand', 'LeftHand', 'leftHand'],
  rightHand: ['J_Bip_R_Hand', 'RightHand', 'rightHand'],
  leftUpperLeg: ['J_Bip_L_UpperLeg', 'LeftUpperLeg', 'leftUpperLeg'],
  rightUpperLeg: ['J_Bip_R_UpperLeg', 'RightUpperLeg', 'rightUpperLeg'],
  leftLowerLeg: ['J_Bip_L_LowerLeg', 'LeftLowerLeg', 'leftLowerLeg'],
  rightLowerLeg: ['J_Bip_R_LowerLeg', 'RightLowerLeg', 'rightLowerLeg'],
} as const;

/**
 * Compute consistent Euler axis signs for both VRM 0.x (faces -Z before rotateVRM0)
 * and VRM 1.0 (faces +Z natively) so pitch, roll, forward arm swing, and elbow flexion
 * are never inverted regardless of model specification version.
 */
export function computeVrmAxisParity(isVrm0: boolean): VrmAxisParity {
  if (isVrm0) {
    // Model local forward is -Z, rotated 180deg around Y by VRMUtils.rotateVRM0.
    // +X is model-right (world-left), +Z is model-back (world-back).
    // Around +X: positive rotation pitches nose (-Z) UP -> downward pitch needs -1.
    // Around +Z: positive rotation tilts head (+Y) toward -X (world-right) -> rollRightSign = +1.
    // Arm forward swing toward -Z around +X needs negative rotation.x -> armForwardSign = -1.
    return {
      forwardSign: -1,
      pitchDownSign: -1,
      rollRightSign: 1,
      armForwardSign: -1,
      elbowForwardLeft: -1,
      elbowForwardRight: 1,
    };
  }

  // VRM 1.0: model faces +Z natively. +X is model-left (world-right), +Z is model-forward.
  // Around +X: positive rotation pitches nose (+Z) DOWN -> pitchDownSign = +1.
  // Around +Z: positive rotation tilts head (+Y) toward -X (world-left) -> rollRightSign = -1.
  // Arm forward swing toward +Z around +X needs positive rotation.x -> armForwardSign = +1.
  return {
    forwardSign: 1,
    pitchDownSign: 1,
    rollRightSign: -1,
    armForwardSign: 1,
    elbowForwardLeft: -1,
    elbowForwardRight: 1,
  };
}

/** Match available VRM expression / morph target names dynamically across VRM 1.0, 0.x, and VRoid/Blender keys. */
export function resolveExpressionBindings(availableNames: string[]): ExpressionLookupResult {
  const exactSet = new Set(availableNames);
  const lowerMap = new Map<string, string>();
  for (const name of availableNames) {
    lowerMap.set(name.toLowerCase(), name);
  }

  const result: ExpressionLookupResult = {
    aa: [],
    oh: [],
    ou: [],
    ee: [],
    ih: [],
    blinkLeft: [],
    blinkRight: [],
    happy: [],
    relaxed: [],
  };

  (Object.keys(EXPRESSION_CANDIDATES) as Array<keyof ExpressionLookupResult>).forEach((key) => {
    const matches: string[] = [];
    for (const candidate of EXPRESSION_CANDIDATES[key]) {
      if (exactSet.has(candidate) && !matches.includes(candidate)) {
        matches.push(candidate);
      } else {
        const insensitive = lowerMap.get(candidate.toLowerCase());
        if (insensitive && !matches.includes(insensitive)) {
          matches.push(insensitive);
        }
      }
    }
    result[key] = matches;
  });

  return result;
}

/** Compute arm Z-rotation polarity so both VRM 0.x and VRM 1.0 fold arms downward (~66 deg) naturally. */
export function computeRelaxedArmSign(lowerArmLocalX: number | undefined, isLeft: boolean): number {
  if (typeof lowerArmLocalX === 'number' && Number.isFinite(lowerArmLocalX) && Math.abs(lowerArmLocalX) > 1e-4) {
    return lowerArmLocalX >= 0 ? -1 : 1;
  }
  return isLeft ? -1 : 1;
}

/** Attenuate happy smile weight when mouth opens wide so blendshapes never over-stack or distort lips. */
export function computeAttenuatedHappy(baseHappy: number, aaWeight: number, ohWeight: number): number {
  const openFactor = Math.min(1, Math.max(aaWeight, ohWeight * 0.85));
  return Math.max(0, Math.min(1, baseHappy * (1 - openFactor * 0.55)));
}

/** Compute generous camera distance from actual avatar bounding height & vertical FOV. */
export function computeSpaciousCameraDistance(
  modelHeight: number,
  fovDeg: number,
  mode: 'portrait' | 'upper-body',
): number {
  const safeHeight = Math.max(0.55, Math.min(2.4, modelHeight || 1.45));
  const halfFovRad = ((fovDeg || 32) * Math.PI) / 360;
  const tanHalf = Math.tan(halfFovRad);
  // Full stage ('upper-body'): avatar fills ~56% of frame height with generous room to roam & ears visible
  // Medium shot ('portrait'): comfortable bust/half-body framing (~34% closer, never jammed in lens)
  const fillRatio = mode === 'portrait' ? 0.84 : 0.56;
  const visibleHeight = safeHeight / fillRatio;
  const distance = visibleHeight / (2 * tanHalf);
  return Math.max(mode === 'portrait' ? 1.55 : 2.35, Math.min(6.2, distance));
}
