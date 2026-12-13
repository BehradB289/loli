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
  head: ['J_Bip_C_Head', 'Head', 'head', 'mixamorigHead'],
  neck: ['J_Bip_C_Neck', 'Neck', 'neck', 'mixamorigNeck'],
  chest: ['J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'Chest', 'chest', 'UpperChest'],
  spine: ['J_Bip_C_Spine', 'Spine', 'spine'],
  leftUpperArm: ['J_Bip_L_UpperArm', 'LeftUpperArm', 'leftUpperArm', 'UpperArm_L'],
  rightUpperArm: ['J_Bip_R_UpperArm', 'RightUpperArm', 'rightUpperArm', 'UpperArm_R'],
  leftLowerArm: ['J_Bip_L_LowerArm', 'LeftLowerArm', 'leftLowerArm', 'LowerArm_L'],
  rightLowerArm: ['J_Bip_R_LowerArm', 'RightLowerArm', 'rightLowerArm', 'LowerArm_R'],
  leftHand: ['J_Bip_L_Hand', 'LeftHand', 'leftHand'],
  rightHand: ['J_Bip_R_Hand', 'RightHand', 'rightHand'],
} as const;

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

/** Compute arm Z-rotation polarity so both VRM 0.x and VRM 1.0 fold arms downward (~68 deg) naturally. */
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
