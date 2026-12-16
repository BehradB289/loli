import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import type { AgentLiveStatus, AvatarAction, AvatarLoadStatus, LipSyncFrame } from '../types/presenter';
import { normalizeVisemeBudget } from '../lib/persianText';
import {
  RAW_BONE_CANDIDATES,
  computeAttenuatedHappy,
  computeBodyProportionProfile,
  computeRelaxedArmSign,
  computeVrmAxisParity,
  resolveExpressionBindings,
  type BodyProportionProfile,
  type ExpressionLookupResult,
  type VrmAxisParity,
} from '../lib/vrmResolver';
import {
  createAutonomousAgentState,
  stepAutonomousAgent,
  triggerAgentAction,
} from '../lib/autonomousAgent';
import { resolvePublicAssetUrl } from '../lib/geminiProxy';

export interface FramingMetrics {
  headY: number;
  maxY: number;
  chestY: number;
  targetY: number;
  headroomHeight: number;
  modelHeight: number;
}

export interface ActionCommand {
  action: AvatarAction;
  token: number;
}

interface AvatarHeadProps {
  sampleLipSync: () => LipSyncFrame;
  activeGlanceToken: number;
  activeCameraYaw: number;
  isGreetingBoost: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  autonomousMode: boolean;
  isShowcaseOpen: boolean;
  actionCommand: ActionCommand | null;
  onHeadTouch: () => void;
  onStatusChange: (status: AvatarLoadStatus) => void;
  onFramingReady: (metrics: FramingMetrics) => void;
  onLiveStatusChange?: (status: AgentLiveStatus) => void;
}

interface ResolvedBones {
  hips: THREE.Object3D | null;
  head: THREE.Object3D | null;
  neck: THREE.Object3D | null;
  chest: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  leftShoulder: THREE.Object3D | null;
  rightShoulder: THREE.Object3D | null;
  leftUpperArm: THREE.Object3D | null;
  rightUpperArm: THREE.Object3D | null;
  leftLowerArm: THREE.Object3D | null;
  rightLowerArm: THREE.Object3D | null;
  leftHand: THREE.Object3D | null;
  rightHand: THREE.Object3D | null;
  leftUpperLeg: THREE.Object3D | null;
  rightUpperLeg: THREE.Object3D | null;
  leftLowerLeg: THREE.Object3D | null;
  rightLowerLeg: THREE.Object3D | null;
  leftFoot: THREE.Object3D | null;
  rightFoot: THREE.Object3D | null;
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

const _headWorldPos = new THREE.Vector3();
const _chestWorldPos = new THREE.Vector3();
const _upperArmWorldPos = new THREE.Vector3();
const _lowerArmWorldPos = new THREE.Vector3();
const _box = new THREE.Box3();

async function probeBinaryAvatar(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) return false;
    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > 0 && contentLength < 64) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function findBone(
  vrm: VRM | null,
  root: THREE.Object3D,
  humanoidKey: Parameters<NonNullable<VRM['humanoid']>['getNormalizedBoneNode']>[0],
  rawCandidates: readonly string[],
): THREE.Object3D | null {
  const normalized = vrm?.humanoid?.getNormalizedBoneNode(humanoidKey) ?? null;
  if (normalized) return normalized;

  for (const name of rawCandidates) {
    const found = root.getObjectByName(name);
    if (found) return found;
  }

  let fuzzy: THREE.Object3D | null = null;
  const lowerCandidates = rawCandidates.map((c) => c.toLowerCase());
  root.traverse((obj) => {
    if (fuzzy || !obj.name) return;
    const lower = obj.name.toLowerCase();
    if (lowerCandidates.some((c) => lower === c || lower.endsWith(c))) {
      fuzzy = obj;
    }
  });
  return fuzzy;
}

export function AvatarHead({
  sampleLipSync,
  activeGlanceToken,
  activeCameraYaw,
  isGreetingBoost,
  isSpeaking,
  isThinking,
  autonomousMode,
  isShowcaseOpen,
  actionCommand,
  onHeadTouch,
  onStatusChange,
  onFramingReady,
  onLiveStatusChange,
}: AvatarHeadProps) {
  const [loadedRoot, setLoadedRoot] = useState<THREE.Object3D | null>(null);
  const [headHitCenter, setHeadHitCenter] = useState<[number, number, number]>([0, 1.25, 0]);
  const [headHitRadius, setHeadHitRadius] = useState(0.24);

  const moverGroupRef = useRef<THREE.Group | null>(null);
  const lookAtTargetRef = useRef<THREE.Object3D | null>(null);

  const vrmRef = useRef<VRM | null>(null);
  const bonesRef = useRef<ResolvedBones | null>(null);
  const armSignRef = useRef<{ left: number; right: number }>({ left: -1, right: 1 });
  const parityRef = useRef<VrmAxisParity>(computeVrmAxisParity(false));
  const proportionRef = useRef<BodyProportionProfile>(
    computeBodyProportionProfile({ modelHeight: 1.45, headY: 1.2 }),
  );
  const modelHeightRef = useRef(1.45);
  const headBaseYRef = useRef(1.25);
  const lastElapsedRef = useRef(0);
  const lastActionTokenRef = useRef(0);

  const expressionBindingsRef = useRef<ExpressionLookupResult | null>(null);
  const morphMapRef = useRef<Map<string, MorphBinding[]>>(new Map());
  const agentStateRef = useRef(createAutonomousAgentState());

  // Smoothed expression weights (zero React setState in useFrame)
  const smoothWeightsRef = useRef({
    aa: 0,
    oh: 0,
    ou: 0,
    ee: 0,
    ih: 0,
    happy: 0.18,
    relaxed: 0.12,
    blinkL: 0,
    blinkR: 0,
  });

  const pointerRef = useRef({ x: 0, y: 0, lastMovedMs: 0 });
  const glanceUntilRef = useRef(0);
  const headTouchUntilRef = useRef(0);
  const blinkStateRef = useRef({
    nextBlinkAt: 2.2,
    blinkStartAt: -1,
    doubleBlinkPending: false,
  });

  const onStatusChangeRef = useRef(onStatusChange);
  const onFramingReadyRef = useRef(onFramingReady);
  const onLiveStatusChangeRef = useRef(onLiveStatusChange);
  const lastLiveStatusKeyRef = useRef('');
  const isShowcaseOpenRef = useRef(isShowcaseOpen);
  onStatusChangeRef.current = onStatusChange;
  onFramingReadyRef.current = onFramingReady;
  onLiveStatusChangeRef.current = onLiveStatusChange;
  isShowcaseOpenRef.current = isShowcaseOpen;

  // Track pointer across window for natural engagement vs free exploration
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointerRef.current.y = -((e.clientY / window.innerHeight) * 2 - 1);
      pointerRef.current.lastMovedMs = performance.now();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Trigger timed 1.9s curious glance toward the right showcase card
  useEffect(() => {
    if (activeGlanceToken > 0) {
      glanceUntilRef.current = performance.now() + 1900;
    }
  }, [activeGlanceToken]);

  // Trigger full-body interactive stage actions (walk, dance, wave, spin, bow, jump, catpose, stretch)
  useEffect(() => {
    if (actionCommand && actionCommand.token > lastActionTokenRef.current) {
      lastActionTokenRef.current = actionCommand.token;
      triggerAgentAction(
        agentStateRef.current,
        actionCommand.action,
        lastElapsedRef.current,
        modelHeightRef.current,
        { isAutonomous: false, isShowcaseOpen: isShowcaseOpenRef.current },
      );
    }
  }, [actionCommand]);

  // Strictly load base-aware avatar.vrm first, then fallback avatar.glb (zero procedural placeholder bust)
  useEffect(() => {
    let cancelled = false;
    let activeRoot: THREE.Object3D | null = null;

    async function loadAvatar() {
      onStatusChangeRef.current('probing');

      const vrmUrl = resolvePublicAssetUrl('avatar.vrm');
      const glbUrl = resolvePublicAssetUrl('avatar.glb');
      let avatarUrl: string | null = null;
      if (await probeBinaryAvatar(vrmUrl)) {
        avatarUrl = vrmUrl;
      } else if (await probeBinaryAvatar(glbUrl)) {
        avatarUrl = glbUrl;
      }

      if (cancelled) return;

      if (!avatarUrl) {
        onStatusChangeRef.current('missing');
        setLoadedRoot(null);
        return;
      }

      onStatusChangeRef.current('loading');

      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));

      try {
        const gltf = await loader.loadAsync(avatarUrl);
        if (cancelled) return;

        const vrm = (gltf.userData?.vrm as VRM | undefined) ?? null;
        const root = vrm ? vrm.scene : gltf.scene;
        activeRoot = root;

        const isVrm0 = vrm?.meta?.metaVersion === '0';
        parityRef.current = computeVrmAxisParity(isVrm0);

        if (vrm) {
          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.combineSkeletons(gltf.scene);
          VRMUtils.rotateVRM0(vrm);
        }

        const morphMap = new Map<string, MorphBinding[]>();
        const discoveredMorphKeys = new Set<string>();

        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.frustumCulled = false;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
              for (const [key, idx] of Object.entries(mesh.morphTargetDictionary)) {
                discoveredMorphKeys.add(key);
                const list = morphMap.get(key) ?? [];
                list.push({ mesh, index: idx });
                morphMap.set(key, list);
              }
            }
          }
        });

        const discoveredExpressions: string[] = [];
        if (vrm?.expressionManager) {
          for (const expr of vrm.expressionManager.expressions) {
            if (expr.expressionName) {
              discoveredExpressions.push(expr.expressionName);
            }
          }
        }

        const allKeys = Array.from(new Set([...discoveredExpressions, ...discoveredMorphKeys]));
        const bindings = resolveExpressionBindings(allKeys);
        expressionBindingsRef.current = bindings;
        morphMapRef.current = morphMap;

        // Resolve full-body humanoid or raw VRoid/Blender bones (including legs & feet for walking/dancing)
        const bones: ResolvedBones = {
          hips: findBone(vrm, root, 'hips', RAW_BONE_CANDIDATES.hips),
          head: findBone(vrm, root, 'head', RAW_BONE_CANDIDATES.head),
          neck: findBone(vrm, root, 'neck', RAW_BONE_CANDIDATES.neck),
          chest: findBone(vrm, root, 'chest', RAW_BONE_CANDIDATES.chest),
          spine: findBone(vrm, root, 'spine', RAW_BONE_CANDIDATES.spine),
          leftShoulder: findBone(vrm, root, 'leftShoulder', RAW_BONE_CANDIDATES.leftShoulder),
          rightShoulder: findBone(vrm, root, 'rightShoulder', RAW_BONE_CANDIDATES.rightShoulder),
          leftUpperArm: findBone(vrm, root, 'leftUpperArm', RAW_BONE_CANDIDATES.leftUpperArm),
          rightUpperArm: findBone(vrm, root, 'rightUpperArm', RAW_BONE_CANDIDATES.rightUpperArm),
          leftLowerArm: findBone(vrm, root, 'leftLowerArm', RAW_BONE_CANDIDATES.leftLowerArm),
          rightLowerArm: findBone(vrm, root, 'rightLowerArm', RAW_BONE_CANDIDATES.rightLowerArm),
          leftHand: findBone(vrm, root, 'leftHand', RAW_BONE_CANDIDATES.leftHand),
          rightHand: findBone(vrm, root, 'rightHand', RAW_BONE_CANDIDATES.rightHand),
          leftUpperLeg: findBone(vrm, root, 'leftUpperLeg', RAW_BONE_CANDIDATES.leftUpperLeg),
          rightUpperLeg: findBone(vrm, root, 'rightUpperLeg', RAW_BONE_CANDIDATES.rightUpperLeg),
          leftLowerLeg: findBone(vrm, root, 'leftLowerLeg', RAW_BONE_CANDIDATES.leftLowerLeg),
          rightLowerLeg: findBone(vrm, root, 'rightLowerLeg', RAW_BONE_CANDIDATES.rightLowerLeg),
          leftFoot: findBone(vrm, root, 'leftFoot', RAW_BONE_CANDIDATES.leftFoot),
          rightFoot: findBone(vrm, root, 'rightFoot', RAW_BONE_CANDIDATES.rightFoot),
        };
        bonesRef.current = bones;

        // Ground avatar cleanly on y = 0 and measure real bounding box + chibi proportions BEFORE folding arms
        root.updateMatrixWorld(true);
        _box.setFromObject(root);
        const minY = Number.isFinite(_box.min.y) ? _box.min.y : 0;
        root.position.y -= minY;
        root.updateMatrixWorld(true);
        _box.setFromObject(root);

        const groundedMaxY = Number.isFinite(_box.max.y) ? Math.max(0.55, _box.max.y) : 1.5;
        const headY = bones.head
          ? bones.head.getWorldPosition(_headWorldPos).y
          : groundedMaxY * 0.72;
        const chestY = bones.chest
          ? bones.chest.getWorldPosition(_chestWorldPos).y
          : groundedMaxY * 0.52;

        // Measure actual bind-pose arm slope (T-pose vs A-pose vs already-hanging chibi arms)
        let armRestDx = 1;
        let armRestDy = 0;
        const armEndBone = bones.leftLowerArm ?? bones.leftHand;
        if (bones.leftUpperArm && armEndBone) {
          bones.leftUpperArm.getWorldPosition(_upperArmWorldPos);
          armEndBone.getWorldPosition(_lowerArmWorldPos);
          armRestDx = _lowerArmWorldPos.x - _upperArmWorldPos.x;
          armRestDy = _lowerArmWorldPos.y - _upperArmWorldPos.y;
        }

        const proportion = computeBodyProportionProfile({
          modelHeight: groundedMaxY,
          headY,
          armRestDx,
          armRestDy,
        });
        proportionRef.current = proportion;

        // Dynamic T-pose/A-pose arm relaxation adapted cleanly to chibi or standard rigs
        const leftSign = computeRelaxedArmSign(bones.leftLowerArm?.position.x, true);
        const rightSign = computeRelaxedArmSign(bones.rightLowerArm?.position.x, false);
        armSignRef.current = { left: leftSign, right: rightSign };
        const parity = parityRef.current;
        const restFold = proportion.armRestFoldZ;

        if (bones.leftUpperArm) {
          bones.leftUpperArm.rotation.z = leftSign * restFold;
          bones.leftUpperArm.rotation.x = parity.armForwardSign * 0.06 * proportion.armForwardScale;
        }
        if (bones.rightUpperArm) {
          bones.rightUpperArm.rotation.z = rightSign * restFold;
          bones.rightUpperArm.rotation.x = parity.armForwardSign * 0.06 * proportion.armForwardScale;
        }
        if (bones.leftLowerArm) {
          bones.leftLowerArm.rotation.z = leftSign * 0.06 * proportion.elbowBendScale;
          bones.leftLowerArm.rotation.y = parity.elbowForwardLeft * 0.18 * proportion.elbowBendScale;
        }
        if (bones.rightLowerArm) {
          bones.rightLowerArm.rotation.z = rightSign * 0.06 * proportion.elbowBendScale;
          bones.rightLowerArm.rotation.y = parity.elbowForwardRight * 0.18 * proportion.elbowBendScale;
        }

        if (vrm?.lookAt && lookAtTargetRef.current) {
          vrm.lookAt.target = lookAtTargetRef.current;
        }

        const headOverhead = Math.max(0.1, groundedMaxY - headY);
        const targetY = (headY + groundedMaxY) * 0.5 - 0.02;
        const headroomHeight = headOverhead * (proportion.chibiFactor > 0.4 ? 1.05 : 1.25);

        modelHeightRef.current = groundedMaxY;
        headBaseYRef.current = headY + headOverhead * (proportion.chibiFactor > 0.4 ? 0.44 : 0.28);

        setHeadHitCenter([0, headY + headOverhead * 0.42, 0.04]);
        setHeadHitRadius(Math.max(0.18, Math.min(0.45, headOverhead * 0.72)));

        if (lookAtTargetRef.current) {
          lookAtTargetRef.current.position.set(0, headBaseYRef.current, 2.4);
        }

        vrmRef.current = vrm;
        setLoadedRoot(root);
        onFramingReadyRef.current({
          headY,
          maxY: groundedMaxY,
          chestY,
          targetY,
          headroomHeight,
          modelHeight: groundedMaxY,
        });
        onStatusChangeRef.current('ready');
      } catch (err) {
        console.warn('[Ajdarkhan AvatarHead] Failed to load avatar:', err);
        if (!cancelled) {
          onStatusChangeRef.current('missing');
          setLoadedRoot(null);
        }
      }
    }

    void loadAvatar();

    return () => {
      cancelled = true;
      if (vrmRef.current) {
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      } else if (activeRoot) {
        VRMUtils.deepDispose(activeRoot);
      }
      bonesRef.current = null;
      morphMapRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (vrmRef.current?.lookAt && lookAtTargetRef.current) {
      vrmRef.current.lookAt.target = lookAtTargetRef.current;
    }
  }, [loadedRoot]);

  const applyExpressionWeight = (key: keyof ExpressionLookupResult, value: number) => {
    const bindings = expressionBindingsRef.current;
    if (!bindings) return;
    const names = bindings[key];
    if (!names || names.length === 0) return;

    const clamped = Math.max(0, Math.min(1, value));
    const vrm = vrmRef.current;

    let appliedViaVrm = false;
    if (vrm?.expressionManager) {
      for (const name of names) {
        const expr = vrm.expressionManager.getExpression(name);
        if (expr) {
          vrm.expressionManager.setValue(name, clamped);
          appliedViaVrm = true;
          break;
        }
      }
    }

    if (!appliedViaVrm) {
      for (const name of names) {
        const targets = morphMapRef.current.get(name);
        if (targets && targets.length > 0) {
          for (const { mesh, index } of targets) {
            if (mesh.morphTargetInfluences) {
              mesh.morphTargetInfluences[index] = clamped;
            }
          }
          break;
        }
      }
    }
  };

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const elapsed = state.clock.getElapsedTime();
    lastElapsedRef.current = elapsed;
    const nowMs = performance.now();

    const vrm = vrmRef.current;
    const bones = bonesRef.current;
    if (!loadedRoot || !bones) return;

    const lip = sampleLipSync();
    const sw = smoothWeightsRef.current;
    const parity = parityRef.current;

    // 1. Velvety-smooth, strictly normalized Persian syllable lip-sync (NEVER clips or over-opens!)
    const mouthAttack = 13;
    const mouthRelease = 16;
    sw.aa = THREE.MathUtils.damp(sw.aa, lip.aa, lip.aa > sw.aa ? mouthAttack : mouthRelease, dt);
    sw.oh = THREE.MathUtils.damp(sw.oh, lip.oh, lip.oh > sw.oh ? mouthAttack : mouthRelease, dt);
    sw.ou = THREE.MathUtils.damp(sw.ou, lip.ou, lip.ou > sw.ou ? mouthAttack : mouthRelease, dt);
    sw.ee = THREE.MathUtils.damp(sw.ee, lip.ee, lip.ee > sw.ee ? mouthAttack : mouthRelease, dt);
    sw.ih = THREE.MathUtils.damp(sw.ih, lip.ih, lip.ih > sw.ih ? mouthAttack : mouthRelease, dt);

    // Final hard anti-clipping safety cap so additive VRM mouth morphs NEVER exceed 0.54 total
    const safeMouth = normalizeVisemeBudget(sw, 0.54, 0.46);

    // 2. Autonomous Sentient Agent + Full-Body Walking & Dance Choreography
    const ptr = pointerRef.current;
    const pointerAgeSec = ptr.lastMovedMs > 0 ? (nowMs - ptr.lastMovedMs) / 1000 : 99;
    const isGlancingAtCard = nowMs < glanceUntilRef.current;
    const isHeadTouched = nowMs < headTouchUntilRef.current;

    const pose = stepAutonomousAgent(agentStateRef.current, {
      elapsed,
      dt,
      pointerX: ptr.x,
      pointerY: ptr.y,
      pointerAgeSec,
      isSpeaking: isSpeaking || lip.isPlaying,
      isThinking,
      isGlancingAtCard,
      isHeadTouched,
      speechEnergy: lip.energy,
      modelHeight: modelHeightRef.current,
      cardYaw: activeCameraYaw,
      autonomousMode,
      isShowcaseOpen,
      cameraX: state.camera.position.x,
      cameraY: state.camera.position.y,
      cameraZ: state.camera.position.z,
      headBaseY: headBaseYRef.current,
      chibiFactor: proportionRef.current.chibiFactor,
    });

    const liveKey = `${pose.liveStatus.mode}|${pose.liveStatus.activeAction ?? ''}|${pose.liveStatus.isAutonomousDecision ? '1' : '0'}`;
    if (liveKey !== lastLiveStatusKeyRef.current) {
      lastLiveStatusKeyRef.current = liveKey;
      onLiveStatusChangeRef.current?.(pose.liveStatus);
    }

    // 3. Organic feline blinking + attenuated smile (never distorts mouth when speaking)
    const blinkState = blinkStateRef.current;
    let targetBlink = 0;
    if (isHeadTouched) {
      targetBlink = 0.88;
    } else {
      if (elapsed >= blinkState.nextBlinkAt && blinkState.blinkStartAt < 0) {
        blinkState.blinkStartAt = elapsed;
        blinkState.doubleBlinkPending = Math.random() < 0.22;
      }

      if (blinkState.blinkStartAt >= 0) {
        const blinkAge = elapsed - blinkState.blinkStartAt;
        const duration = 0.14;
        if (blinkAge <= duration) {
          targetBlink = Math.sin((blinkAge / duration) * Math.PI);
        } else if (blinkState.doubleBlinkPending) {
          blinkState.doubleBlinkPending = false;
          blinkState.blinkStartAt = elapsed + 0.08;
        } else {
          blinkState.blinkStartAt = -1;
          blinkState.nextBlinkAt = elapsed + 2.4 + Math.random() * 2.6;
        }
      }
    }

    sw.blinkL = THREE.MathUtils.damp(sw.blinkL, targetBlink, 24, dt);
    sw.blinkR = THREE.MathUtils.damp(sw.blinkR, targetBlink, 24, dt);

    const baseHappy = Math.min(
      0.74,
      (isHeadTouched ? 0.7 : isGreetingBoost ? 0.36 : 0.18) + pose.emoteHappyBoost,
    );
    const attenuatedHappy = computeAttenuatedHappy(
      baseHappy,
      safeMouth.aa + safeMouth.ee * 0.5,
      safeMouth.oh + safeMouth.ou * 0.6,
    );
    sw.happy = THREE.MathUtils.damp(sw.happy, attenuatedHappy, 7, dt);
    sw.relaxed = THREE.MathUtils.damp(
      sw.relaxed,
      Math.min(0.42, (isHeadTouched ? 0.32 : 0.1) + pose.emoteRelaxedBoost),
      7,
      dt,
    );

    applyExpressionWeight('aa', safeMouth.aa);
    applyExpressionWeight('oh', safeMouth.oh);
    applyExpressionWeight('ou', safeMouth.ou);
    applyExpressionWeight('ee', safeMouth.ee);
    applyExpressionWeight('ih', safeMouth.ih);
    applyExpressionWeight('blinkLeft', sw.blinkL);
    applyExpressionWeight('blinkRight', sw.blinkR);
    applyExpressionWeight('happy', sw.happy);
    applyExpressionWeight('relaxed', sw.relaxed);

    // 4. Smooth world-space walking position, bounce, and facing yaw
    if (moverGroupRef.current) {
      moverGroupRef.current.position.x = THREE.MathUtils.damp(
        moverGroupRef.current.position.x,
        pose.rootX,
        7,
        dt,
      );
      moverGroupRef.current.position.y = THREE.MathUtils.damp(
        moverGroupRef.current.position.y,
        pose.rootY,
        12,
        dt,
      );
      moverGroupRef.current.position.z = THREE.MathUtils.damp(
        moverGroupRef.current.position.z,
        pose.rootZ,
        7,
        dt,
      );
      moverGroupRef.current.rotation.y = pose.rootYaw;
    }

    // World-space eye-first lookAt directly locked onto the live monitor/camera lens when making eye contact
    if (lookAtTargetRef.current) {
      const worldHeadX = moverGroupRef.current?.position.x ?? 0;
      const worldHeadY = headBaseYRef.current + (moverGroupRef.current?.position.y ?? 0);
      const worldHeadZ = moverGroupRef.current?.position.z ?? 0;

      const freeTargetX = worldHeadX + pose.lookWorldX;
      const freeTargetY = worldHeadY + pose.lookWorldY;
      const freeTargetZ = worldHeadZ + pose.lookWorldZ;

      // Direct dead-center monitor/viewer eye-contact point (live camera lens!)
      const camTargetX = state.camera.position.x + pose.lookWorldX * 0.04;
      const camTargetY = state.camera.position.y + pose.lookWorldY * 0.08;
      const camTargetZ = state.camera.position.z;

      const ec = pose.eyeContactStrength;
      const desiredLookX = freeTargetX * (1 - ec) + camTargetX * ec;
      const desiredLookY = freeTargetY * (1 - ec) + camTargetY * ec;
      const desiredLookZ = freeTargetZ * (1 - ec) + camTargetZ * ec;

      lookAtTargetRef.current.position.x = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.x,
        desiredLookX,
        12,
        dt,
      );
      lookAtTargetRef.current.position.y = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.y,
        desiredLookY,
        12,
        dt,
      );
      lookAtTargetRef.current.position.z = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.z,
        desiredLookZ,
        12,
        dt,
      );
    }

    // 5. Full-body silky bone interpolation with mathematically verified VRM 0.x / 1.0 parity
    if (bones.hips) {
      bones.hips.rotation.z = THREE.MathUtils.damp(
        bones.hips.rotation.z,
        parity.rollRightSign * pose.hipsRollRight,
        7,
        dt,
      );
    }

    if (bones.head) {
      bones.head.rotation.y = THREE.MathUtils.damp(bones.head.rotation.y, pose.headYaw * 0.68, 5, dt);
      bones.head.rotation.x = THREE.MathUtils.damp(
        bones.head.rotation.x,
        parity.pitchDownSign * pose.headPitchDown * 0.68,
        5.5,
        dt,
      );
      bones.head.rotation.z = THREE.MathUtils.damp(
        bones.head.rotation.z,
        parity.rollRightSign * pose.headRollRight,
        6,
        dt,
      );
    }

    if (bones.neck) {
      bones.neck.rotation.y = THREE.MathUtils.damp(bones.neck.rotation.y, pose.headYaw * 0.32, 4.5, dt);
      bones.neck.rotation.x = THREE.MathUtils.damp(
        bones.neck.rotation.x,
        parity.pitchDownSign * pose.headPitchDown * 0.32,
        5,
        dt,
      );
    }

    if (bones.spine) {
      bones.spine.rotation.y = THREE.MathUtils.damp(bones.spine.rotation.y, pose.spineYaw, 5, dt);
      bones.spine.rotation.x = THREE.MathUtils.damp(
        bones.spine.rotation.x,
        parity.pitchDownSign * pose.spinePitchDown,
        5,
        dt,
      );
      bones.spine.rotation.z = THREE.MathUtils.damp(
        bones.spine.rotation.z,
        parity.rollRightSign * pose.spineRollRight,
        5,
        dt,
      );
    }

    if (bones.chest) {
      bones.chest.rotation.x = THREE.MathUtils.damp(
        bones.chest.rotation.x,
        parity.pitchDownSign * pose.chestPitchDown,
        5,
        dt,
      );
    }

    const { left: leftSign, right: rightSign } = armSignRef.current;
    const armRestFold = proportionRef.current.armRestFoldZ;
    const forearmRestZ = 0.06 * proportionRef.current.elbowBendScale;

    if (bones.leftUpperArm) {
      bones.leftUpperArm.rotation.z = THREE.MathUtils.damp(
        bones.leftUpperArm.rotation.z,
        leftSign * (armRestFold - pose.leftArmLift),
        7,
        dt,
      );
      bones.leftUpperArm.rotation.x = THREE.MathUtils.damp(
        bones.leftUpperArm.rotation.x,
        parity.armForwardSign * pose.leftArmForward,
        7,
        dt,
      );
    }

    if (bones.rightUpperArm) {
      bones.rightUpperArm.rotation.z = THREE.MathUtils.damp(
        bones.rightUpperArm.rotation.z,
        rightSign * (armRestFold - pose.rightArmLift),
        7,
        dt,
      );
      bones.rightUpperArm.rotation.x = THREE.MathUtils.damp(
        bones.rightUpperArm.rotation.x,
        parity.armForwardSign * pose.rightArmForward,
        7,
        dt,
      );
    }

    if (bones.leftLowerArm) {
      bones.leftLowerArm.rotation.z = THREE.MathUtils.damp(
        bones.leftLowerArm.rotation.z,
        leftSign * (forearmRestZ + pose.leftForearmTilt),
        8,
        dt,
      );
      bones.leftLowerArm.rotation.y = THREE.MathUtils.damp(
        bones.leftLowerArm.rotation.y,
        parity.elbowForwardLeft * pose.leftElbowBend,
        8,
        dt,
      );
    }

    if (bones.rightLowerArm) {
      bones.rightLowerArm.rotation.z = THREE.MathUtils.damp(
        bones.rightLowerArm.rotation.z,
        rightSign * (forearmRestZ + pose.rightForearmTilt),
        8,
        dt,
      );
      bones.rightLowerArm.rotation.y = THREE.MathUtils.damp(
        bones.rightLowerArm.rotation.y,
        parity.elbowForwardRight * pose.rightElbowBend,
        8,
        dt,
      );
    }

    // Full bipedal walking & dance leg kinematics (upper legs, anatomical knees, ankles)
    if (bones.leftUpperLeg) {
      bones.leftUpperLeg.rotation.x = THREE.MathUtils.damp(
        bones.leftUpperLeg.rotation.x,
        parity.legForwardSign * pose.leftLegForward,
        9,
        dt,
      );
    }
    if (bones.rightUpperLeg) {
      bones.rightUpperLeg.rotation.x = THREE.MathUtils.damp(
        bones.rightUpperLeg.rotation.x,
        parity.legForwardSign * pose.rightLegForward,
        9,
        dt,
      );
    }
    if (bones.leftLowerLeg) {
      bones.leftLowerLeg.rotation.x = THREE.MathUtils.damp(
        bones.leftLowerLeg.rotation.x,
        parity.kneeBendBackSign * pose.leftKneeBend,
        10,
        dt,
      );
    }
    if (bones.rightLowerLeg) {
      bones.rightLowerLeg.rotation.x = THREE.MathUtils.damp(
        bones.rightLowerLeg.rotation.x,
        parity.kneeBendBackSign * pose.rightKneeBend,
        10,
        dt,
      );
    }
    if (bones.leftFoot) {
      bones.leftFoot.rotation.x = THREE.MathUtils.damp(
        bones.leftFoot.rotation.x,
        parity.legForwardSign * pose.leftFootPitch,
        9,
        dt,
      );
    }
    if (bones.rightFoot) {
      bones.rightFoot.rotation.x = THREE.MathUtils.damp(
        bones.rightFoot.rotation.x,
        parity.legForwardSign * pose.rightFootPitch,
        9,
        dt,
      );
    }

    // 6. Sync world matrices first so vrm.lookAt reads zero-lag head & monitor-lens positions, then update SpringBones
    if (vrm) {
      moverGroupRef.current?.updateMatrixWorld(true);
      lookAtTargetRef.current?.updateMatrixWorld(true);
      vrm.update(dt);
    }
  });

  const handleHeadPointerDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    headTouchUntilRef.current = performance.now() + 1800;
    onHeadTouch();
  };

  return (
    <group>
      <object3D ref={lookAtTargetRef} position={[0, 1.25, 2.4]} />

      {loadedRoot && (
        <group ref={moverGroupRef}>
          <primitive object={loadedRoot} />
          <mesh
            position={headHitCenter}
            onPointerDown={handleHeadPointerDown}
            onPointerOver={() => {
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              document.body.style.cursor = 'auto';
            }}
          >
            <sphereGeometry args={[headHitRadius, 16, 16]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        </group>
      )}
    </group>
  );
}
