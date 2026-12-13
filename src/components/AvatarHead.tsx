import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import type { AvatarLoadStatus, LipSyncFrame } from '../types/presenter';
import {
  RAW_BONE_CANDIDATES,
  computeAttenuatedHappy,
  computeRelaxedArmSign,
  computeVrmAxisParity,
  resolveExpressionBindings,
  type ExpressionLookupResult,
  type VrmAxisParity,
} from '../lib/vrmResolver';
import {
  createAutonomousAgentState,
  stepAutonomousAgent,
} from '../lib/autonomousAgent';

export interface FramingMetrics {
  headY: number;
  maxY: number;
  chestY: number;
  targetY: number;
  headroomHeight: number;
  modelHeight: number;
}

interface AvatarHeadProps {
  sampleLipSync: () => LipSyncFrame;
  activeGlanceToken: number;
  activeCameraYaw: number;
  isGreetingBoost: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  onHeadTouch: () => void;
  onStatusChange: (status: AvatarLoadStatus) => void;
  onFramingReady: (metrics: FramingMetrics) => void;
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
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

const _headWorldPos = new THREE.Vector3();
const _chestWorldPos = new THREE.Vector3();
const _box = new THREE.Box3();

async function probeBinaryAvatar(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    // Reject SPA HTML fallback responses
    if (contentType.includes('text/html')) return false;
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
  onHeadTouch,
  onStatusChange,
  onFramingReady,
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
  const modelHeightRef = useRef(1.45);
  const headBaseYRef = useRef(1.25);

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
  onStatusChangeRef.current = onStatusChange;
  onFramingReadyRef.current = onFramingReady;

  // Track pointer across window with timestamp so Luna naturally switches between engaging & exploring
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointerRef.current.y = -((e.clientY / window.innerHeight) * 2 - 1);
      pointerRef.current.lastMovedMs = performance.now();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Trigger timed 1.9s curious glance toward the right showcase card whenever activeGlanceToken increments
  useEffect(() => {
    if (activeGlanceToken > 0) {
      glanceUntilRef.current = performance.now() + 1900;
    }
  }, [activeGlanceToken]);

  // Strictly load /avatar.vrm first, then fallback /avatar.glb (zero procedural placeholder bust)
  useEffect(() => {
    let cancelled = false;
    let activeRoot: THREE.Object3D | null = null;

    async function loadAvatar() {
      onStatusChangeRef.current('probing');

      let avatarUrl: string | null = null;
      if (await probeBinaryAvatar('/avatar.vrm')) {
        avatarUrl = '/avatar.vrm';
      } else if (await probeBinaryAvatar('/avatar.glb')) {
        avatarUrl = '/avatar.glb';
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

        // Disable frustum culling on every mesh so cat ears, hair, and tail never clip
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

        // Auto-inspect VRM expressions + raw mesh morphTargetDictionary keys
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

        console.info('[Luna AvatarHead] Loaded:', avatarUrl, {
          isVrm: Boolean(vrm),
          metaVersion: vrm?.meta?.metaVersion ?? 'glb',
          vrmExpressions: discoveredExpressions.length,
          morphTargets: discoveredMorphKeys.size,
        });

        // Resolve humanoid or raw VRoid/Blender bones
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
        };
        bonesRef.current = bones;

        // Dynamic T-pose elimination with exact VRM 0.x / 1.0 parity
        const leftSign = computeRelaxedArmSign(bones.leftLowerArm?.position.x, true);
        const rightSign = computeRelaxedArmSign(bones.rightLowerArm?.position.x, false);
        armSignRef.current = { left: leftSign, right: rightSign };
        const parity = parityRef.current;

        if (bones.leftUpperArm) {
          bones.leftUpperArm.rotation.z = leftSign * 1.14;
          bones.leftUpperArm.rotation.x = parity.armForwardSign * 0.08;
        }
        if (bones.rightUpperArm) {
          bones.rightUpperArm.rotation.z = rightSign * 1.14;
          bones.rightUpperArm.rotation.x = parity.armForwardSign * 0.08;
        }
        if (bones.leftLowerArm) {
          bones.leftLowerArm.rotation.z = leftSign * 0.08;
          bones.leftLowerArm.rotation.y = parity.elbowForwardLeft * 0.22;
        }
        if (bones.rightLowerArm) {
          bones.rightLowerArm.rotation.z = rightSign * 0.08;
          bones.rightLowerArm.rotation.y = parity.elbowForwardRight * 0.22;
        }

        // Bind lookAt to the UNROTATED world-space Object3D so VRM 0.x 180deg root rotation NEVER reverses gaze!
        if (vrm?.lookAt && lookAtTargetRef.current) {
          vrm.lookAt.target = lookAtTargetRef.current;
        }

        // Ground avatar cleanly on y = 0 and measure real bounding box
        root.updateMatrixWorld(true);
        _box.setFromObject(root);
        const minY = Number.isFinite(_box.min.y) ? _box.min.y : 0;
        root.position.y -= minY;
        root.updateMatrixWorld(true);
        _box.setFromObject(root);

        const groundedMaxY = Number.isFinite(_box.max.y) ? Math.max(0.6, _box.max.y) : 1.5;
        const headY = bones.head
          ? bones.head.getWorldPosition(_headWorldPos).y
          : groundedMaxY * 0.78;
        const chestY = bones.chest
          ? bones.chest.getWorldPosition(_chestWorldPos).y
          : groundedMaxY * 0.58;

        const earOverhead = Math.max(0.1, groundedMaxY - headY);
        const targetY = (headY + groundedMaxY) * 0.5 - 0.02;
        const headroomHeight = earOverhead * 1.25;

        modelHeightRef.current = groundedMaxY;
        headBaseYRef.current = headY + earOverhead * 0.28;

        setHeadHitCenter([0, headY + earOverhead * 0.34, 0.02]);
        setHeadHitRadius(Math.max(0.16, Math.min(0.32, earOverhead * 1.15)));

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
        console.warn('[Luna AvatarHead] Failed to load avatar:', err);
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

  // Re-ensure lookAt target binding once ref mounts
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
    const nowMs = performance.now();

    const vrm = vrmRef.current;
    const bones = bonesRef.current;
    if (!loadedRoot || !bones) return;

    const lip = sampleLipSync();
    const sw = smoothWeightsRef.current;
    const parity = parityRef.current;

    // 1. Silky critically-damped lip-sync smoothing
    const targetAa = lip.jaw * 0.94;
    const targetOh = lip.funnel * 0.82;
    const targetOu = lip.funnel * 0.54;
    const targetEe = lip.wide * 0.76;
    const targetIh = lip.wide * 0.5;

    sw.aa = THREE.MathUtils.damp(sw.aa, targetAa, targetAa > sw.aa ? 20 : 24, dt);
    sw.oh = THREE.MathUtils.damp(sw.oh, targetOh, targetOh > sw.oh ? 20 : 24, dt);
    sw.ou = THREE.MathUtils.damp(sw.ou, targetOu, targetOu > sw.ou ? 20 : 24, dt);
    sw.ee = THREE.MathUtils.damp(sw.ee, targetEe, targetEe > sw.ee ? 20 : 24, dt);
    sw.ih = THREE.MathUtils.damp(sw.ih, targetIh, targetIh > sw.ih ? 20 : 24, dt);

    // 2. Playful head-touch reaction & organic feline blinking
    const isHeadTouched = nowMs < headTouchUntilRef.current;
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

    sw.blinkL = THREE.MathUtils.damp(sw.blinkL, targetBlink, 26, dt);
    sw.blinkR = THREE.MathUtils.damp(sw.blinkR, targetBlink, 26, dt);

    const desiredBaseHappy = isHeadTouched ? 0.74 : isGreetingBoost ? 0.42 : 0.2;
    const attenuatedHappy = computeAttenuatedHappy(desiredBaseHappy, sw.aa, sw.oh);
    sw.happy = THREE.MathUtils.damp(sw.happy, attenuatedHappy, 7, dt);
    sw.relaxed = THREE.MathUtils.damp(sw.relaxed, isHeadTouched ? 0.34 : 0.12, 7, dt);

    applyExpressionWeight('aa', sw.aa);
    applyExpressionWeight('oh', sw.oh);
    applyExpressionWeight('ou', sw.ou);
    applyExpressionWeight('ee', sw.ee);
    applyExpressionWeight('ih', sw.ih);
    applyExpressionWeight('blinkLeft', sw.blinkL);
    applyExpressionWeight('blinkRight', sw.blinkR);
    applyExpressionWeight('happy', sw.happy);
    applyExpressionWeight('relaxed', sw.relaxed);

    // 3. Autonomous Sentient Agent Choreography (free roaming, curiosity gaze, expressive gestures)
    const ptr = pointerRef.current;
    const pointerAgeSec = ptr.lastMovedMs > 0 ? (nowMs - ptr.lastMovedMs) / 1000 : 99;
    const isGlancingAtCard = nowMs < glanceUntilRef.current;

    const pose = stepAutonomousAgent(agentStateRef.current, {
      elapsed,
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
    });

    // Smooth world-space stage roaming & turning (never snapped or robotic)
    if (moverGroupRef.current) {
      moverGroupRef.current.position.x = THREE.MathUtils.damp(
        moverGroupRef.current.position.x,
        pose.rootX,
        1.6,
        dt,
      );
      moverGroupRef.current.position.y = THREE.MathUtils.damp(
        moverGroupRef.current.position.y,
        pose.rootY,
        3.2,
        dt,
      );
      moverGroupRef.current.position.z = THREE.MathUtils.damp(
        moverGroupRef.current.position.z,
        pose.rootZ,
        1.6,
        dt,
      );
      moverGroupRef.current.rotation.y = THREE.MathUtils.damp(
        moverGroupRef.current.rotation.y,
        pose.rootYaw,
        2.4,
        dt,
      );
    }

    // Eye-first lookAt in UNROTATED WORLD SPACE (eyes lead rapidly, head/neck/torso follow smoothly)
    if (lookAtTargetRef.current) {
      const worldHeadX = moverGroupRef.current?.position.x ?? 0;
      const worldHeadY = headBaseYRef.current + (moverGroupRef.current?.position.y ?? 0);
      const worldHeadZ = moverGroupRef.current?.position.z ?? 0;

      lookAtTargetRef.current.position.x = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.x,
        worldHeadX + pose.lookWorldX,
        12,
        dt,
      );
      lookAtTargetRef.current.position.y = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.y,
        worldHeadY + pose.lookWorldY,
        12,
        dt,
      );
      lookAtTargetRef.current.position.z = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.z,
        worldHeadZ + pose.lookWorldZ,
        12,
        dt,
      );
    }

    // 4. Silky-smooth bone interpolation with exact VRM 0.x / 1.0 axis parity
    if (bones.head) {
      bones.head.rotation.y = THREE.MathUtils.damp(bones.head.rotation.y, pose.headYaw * 0.68, 4.8, dt);
      bones.head.rotation.x = THREE.MathUtils.damp(
        bones.head.rotation.x,
        parity.pitchDownSign * pose.headPitchDown * 0.68,
        5.2,
        dt,
      );
      bones.head.rotation.z = THREE.MathUtils.damp(
        bones.head.rotation.z,
        parity.rollRightSign * pose.headRollRight,
        5.5,
        dt,
      );
    }

    if (bones.neck) {
      bones.neck.rotation.y = THREE.MathUtils.damp(bones.neck.rotation.y, pose.headYaw * 0.32, 4.2, dt);
      bones.neck.rotation.x = THREE.MathUtils.damp(
        bones.neck.rotation.x,
        parity.pitchDownSign * pose.headPitchDown * 0.32,
        4.6,
        dt,
      );
    }

    if (bones.spine) {
      bones.spine.rotation.y = THREE.MathUtils.damp(bones.spine.rotation.y, pose.spineYaw, 3.0, dt);
      bones.spine.rotation.x = THREE.MathUtils.damp(
        bones.spine.rotation.x,
        parity.pitchDownSign * pose.spinePitchDown,
        3.6,
        dt,
      );
      bones.spine.rotation.z = THREE.MathUtils.damp(
        bones.spine.rotation.z,
        parity.rollRightSign * pose.spineRollRight,
        3.2,
        dt,
      );
    }

    if (bones.chest) {
      bones.chest.rotation.x = THREE.MathUtils.damp(
        bones.chest.rotation.x,
        parity.pitchDownSign * pose.chestPitchDown,
        4.5,
        dt,
      );
    }

    const { left: leftSign, right: rightSign } = armSignRef.current;

    if (bones.leftUpperArm) {
      bones.leftUpperArm.rotation.z = THREE.MathUtils.damp(
        bones.leftUpperArm.rotation.z,
        leftSign * (1.14 - pose.leftArmLift),
        4.5,
        dt,
      );
      bones.leftUpperArm.rotation.x = THREE.MathUtils.damp(
        bones.leftUpperArm.rotation.x,
        parity.armForwardSign * pose.leftArmForward,
        4.5,
        dt,
      );
    }

    if (bones.rightUpperArm) {
      bones.rightUpperArm.rotation.z = THREE.MathUtils.damp(
        bones.rightUpperArm.rotation.z,
        rightSign * (1.14 - pose.rightArmLift),
        4.5,
        dt,
      );
      bones.rightUpperArm.rotation.x = THREE.MathUtils.damp(
        bones.rightUpperArm.rotation.x,
        parity.armForwardSign * pose.rightArmForward,
        4.5,
        dt,
      );
    }

    if (bones.leftLowerArm) {
      bones.leftLowerArm.rotation.z = THREE.MathUtils.damp(
        bones.leftLowerArm.rotation.z,
        leftSign * 0.08,
        5.0,
        dt,
      );
      bones.leftLowerArm.rotation.y = THREE.MathUtils.damp(
        bones.leftLowerArm.rotation.y,
        parity.elbowForwardLeft * pose.leftElbowBend,
        5.0,
        dt,
      );
    }

    if (bones.rightLowerArm) {
      bones.rightLowerArm.rotation.z = THREE.MathUtils.damp(
        bones.rightLowerArm.rotation.z,
        rightSign * 0.08,
        5.0,
        dt,
      );
      bones.rightLowerArm.rotation.y = THREE.MathUtils.damp(
        bones.rightLowerArm.rotation.y,
        parity.elbowForwardRight * pose.rightElbowBend,
        5.0,
        dt,
      );
    }

    if (bones.leftUpperLeg) {
      bones.leftUpperLeg.rotation.x = THREE.MathUtils.damp(
        bones.leftUpperLeg.rotation.x,
        parity.pitchDownSign * pose.leftLegPitch,
        3.2,
        dt,
      );
    }
    if (bones.rightUpperLeg) {
      bones.rightUpperLeg.rotation.x = THREE.MathUtils.damp(
        bones.rightUpperLeg.rotation.x,
        parity.pitchDownSign * pose.rightLegPitch,
        3.2,
        dt,
      );
    }

    // 5. Update VRM SpringBone physics (cat ears, bangs, hair, tail) safely with clamped dt
    if (vrm) {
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
      {/* World-space unrotated gaze target — immune to VRM 0.x 180° root flip */}
      <object3D ref={lookAtTargetRef} position={[0, 1.25, 2.4]} />

      {loadedRoot && (
        <group ref={moverGroupRef}>
          <primitive object={loadedRoot} />
          {/* Head + cat-ear raycasting proxy moves smoothly with Luna */}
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
