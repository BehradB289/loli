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
  resolveExpressionBindings,
  type ExpressionLookupResult,
} from '../lib/vrmResolver';

export interface FramingMetrics {
  headY: number;
  maxY: number;
  chestY: number;
  targetY: number;
  headroomHeight: number;
}

interface AvatarHeadProps {
  sampleLipSync: () => LipSyncFrame;
  activeGlanceToken: number;
  activeCameraYaw: number;
  isGreetingBoost: boolean;
  onHeadTouch: () => void;
  onStatusChange: (status: AvatarLoadStatus) => void;
  onFramingReady: (metrics: FramingMetrics) => void;
}

interface ResolvedBones {
  head: THREE.Object3D | null;
  neck: THREE.Object3D | null;
  chest: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  leftUpperArm: THREE.Object3D | null;
  rightUpperArm: THREE.Object3D | null;
  leftLowerArm: THREE.Object3D | null;
  rightLowerArm: THREE.Object3D | null;
  leftHand: THREE.Object3D | null;
  rightHand: THREE.Object3D | null;
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

const _headWorldPos = new THREE.Vector3();
const _chestWorldPos = new THREE.Vector3();
const _box = new THREE.Box3();
const _lookTargetDesired = new THREE.Vector3();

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
  onHeadTouch,
  onStatusChange,
  onFramingReady,
}: AvatarHeadProps) {
  const [loadedRoot, setLoadedRoot] = useState<THREE.Object3D | null>(null);
  const [headHitCenter, setHeadHitCenter] = useState<[number, number, number]>([0, 1.38, 0]);
  const [headHitRadius, setHeadHitRadius] = useState(0.24);

  const vrmRef = useRef<VRM | null>(null);
  const bonesRef = useRef<ResolvedBones | null>(null);
  const armSignRef = useRef<{ left: number; right: number }>({ left: -1, right: 1 });
  const lookAtTargetRef = useRef<THREE.Object3D | null>(null);

  const expressionBindingsRef = useRef<ExpressionLookupResult | null>(null);
  const morphMapRef = useRef<Map<string, MorphBinding[]>>(new Map());

  // Smoothed expression & motion state (zero React setState in useFrame)
  const smoothWeightsRef = useRef({
    aa: 0,
    oh: 0,
    ou: 0,
    ee: 0,
    ih: 0,
    happy: 0.16,
    relaxed: 0.1,
    blinkL: 0,
    blinkR: 0,
  });

  const pointerNdcRef = useRef({ x: 0, y: 0 });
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

  // Track pointer across window for natural eye-first gaze tracking
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      pointerNdcRef.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointerNdcRef.current.y = -((e.clientY / window.innerHeight) * 2 - 1);
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Trigger timed 1.4s glance toward the right showcase card whenever activeGlanceToken increments
  useEffect(() => {
    if (activeGlanceToken > 0) {
      glanceUntilRef.current = performance.now() + 1400;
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

        if (vrm) {
          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.combineSkeletons(gltf.scene);
          VRMUtils.rotateVRM0(vrm);
        }

        // Disable frustum culling on every mesh/skinned mesh so ears & hair never pop out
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
          vrmExpressions: discoveredExpressions,
          morphTargets: Array.from(discoveredMorphKeys),
          resolvedBindings: bindings,
        });

        // Resolve humanoid or raw VRoid/Blender bones
        const bones: ResolvedBones = {
          head: findBone(vrm, root, 'head', RAW_BONE_CANDIDATES.head),
          neck: findBone(vrm, root, 'neck', RAW_BONE_CANDIDATES.neck),
          chest: findBone(vrm, root, 'chest', RAW_BONE_CANDIDATES.chest),
          spine: findBone(vrm, root, 'spine', RAW_BONE_CANDIDATES.spine),
          leftUpperArm: findBone(vrm, root, 'leftUpperArm', RAW_BONE_CANDIDATES.leftUpperArm),
          rightUpperArm: findBone(vrm, root, 'rightUpperArm', RAW_BONE_CANDIDATES.rightUpperArm),
          leftLowerArm: findBone(vrm, root, 'leftLowerArm', RAW_BONE_CANDIDATES.leftLowerArm),
          rightLowerArm: findBone(vrm, root, 'rightLowerArm', RAW_BONE_CANDIDATES.rightLowerArm),
          leftHand: findBone(vrm, root, 'leftHand', RAW_BONE_CANDIDATES.leftHand),
          rightHand: findBone(vrm, root, 'rightHand', RAW_BONE_CANDIDATES.rightHand),
        };
        bonesRef.current = bones;

        // Dynamic T-pose elimination polarity
        const leftSign = computeRelaxedArmSign(bones.leftLowerArm?.position.x, true);
        const rightSign = computeRelaxedArmSign(bones.rightLowerArm?.position.x, false);
        armSignRef.current = { left: leftSign, right: rightSign };

        if (bones.leftUpperArm) {
          bones.leftUpperArm.rotation.z = leftSign * 1.18;
          bones.leftUpperArm.rotation.x = 0.08;
        }
        if (bones.rightUpperArm) {
          bones.rightUpperArm.rotation.z = rightSign * 1.18;
          bones.rightUpperArm.rotation.x = 0.08;
        }
        if (bones.leftLowerArm) {
          bones.leftLowerArm.rotation.z = leftSign * 0.14;
          bones.leftLowerArm.rotation.y = -leftSign * 0.18;
        }
        if (bones.rightLowerArm) {
          bones.rightLowerArm.rotation.z = rightSign * 0.14;
          bones.rightLowerArm.rotation.y = -rightSign * 0.18;
        }

        // Attach eye-first lookAt target
        const lookObj = new THREE.Object3D();
        lookObj.position.set(0, 1.4, 2.2);
        root.add(lookObj);
        lookAtTargetRef.current = lookObj;
        if (vrm?.lookAt) {
          vrm.lookAt.target = lookObj;
        }

        // Compute world bounding box + head/chest metrics with 22% cat-ear headroom
        root.updateMatrixWorld(true);
        _box.setFromObject(root);
        const maxY = Number.isFinite(_box.max.y) ? _box.max.y : 1.6;
        const minY = Number.isFinite(_box.min.y) ? _box.min.y : 0;

        // Ground avatar cleanly on y = 0
        root.position.y -= minY;
        root.updateMatrixWorld(true);
        _box.setFromObject(root);

        const groundedMaxY = _box.max.y;
        const headY = bones.head
          ? bones.head.getWorldPosition(_headWorldPos).y
          : groundedMaxY * 0.82;
        const chestY = bones.chest
          ? bones.chest.getWorldPosition(_chestWorldPos).y
          : groundedMaxY * 0.66;

        // Guarantee full cat-ear headroom without top clipping
        const earOverhead = Math.max(0.12, groundedMaxY - headY);
        const targetY = (headY + groundedMaxY) * 0.5 - 0.02;
        const headroomHeight = earOverhead * 1.22;

        setHeadHitCenter([0, headY + earOverhead * 0.35, 0.02]);
        setHeadHitRadius(Math.max(0.18, Math.min(0.32, earOverhead * 1.15)));

        vrmRef.current = vrm;
        setLoadedRoot(root);
        onFramingReadyRef.current({
          headY,
          maxY: groundedMaxY,
          chestY,
          targetY,
          headroomHeight,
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

    // 1. Snappy critically-damped lip-sync smoothing (lambda 22 attack, 26 release)
    const targetAa = lip.jaw * 0.95;
    const targetOh = lip.funnel * 0.85;
    const targetOu = lip.funnel * 0.55;
    const targetEe = lip.wide * 0.78;
    const targetIh = lip.wide * 0.52;

    sw.aa = THREE.MathUtils.damp(sw.aa, targetAa, targetAa > sw.aa ? 22 : 26, dt);
    sw.oh = THREE.MathUtils.damp(sw.oh, targetOh, targetOh > sw.oh ? 22 : 26, dt);
    sw.ou = THREE.MathUtils.damp(sw.ou, targetOu, targetOu > sw.ou ? 22 : 26, dt);
    sw.ee = THREE.MathUtils.damp(sw.ee, targetEe, targetEe > sw.ee ? 22 : 26, dt);
    sw.ih = THREE.MathUtils.damp(sw.ih, targetIh, targetIh > sw.ih ? 22 : 26, dt);

    // 2. Playful head-touch reaction & stochastic feline blinking
    const isHeadTouched = nowMs < headTouchUntilRef.current;
    const blinkState = blinkStateRef.current;

    let targetBlink = 0;
    if (isHeadTouched) {
      targetBlink = 0.88; // happy closed-eye feline squint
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
          blinkState.nextBlinkAt = elapsed + 2.5 + Math.random() * 2.3;
        }
      }
    }

    sw.blinkL = THREE.MathUtils.damp(sw.blinkL, targetBlink, 28, dt);
    sw.blinkR = THREE.MathUtils.damp(sw.blinkR, targetBlink, 28, dt);

    // Attenuated warm resting smile (boosted on greeting / head touch)
    const desiredBaseHappy = isHeadTouched ? 0.72 : isGreetingBoost ? 0.38 : 0.16;
    const attenuatedHappy = computeAttenuatedHappy(desiredBaseHappy, sw.aa, sw.oh);
    sw.happy = THREE.MathUtils.damp(sw.happy, attenuatedHappy, 8, dt);
    sw.relaxed = THREE.MathUtils.damp(sw.relaxed, isHeadTouched ? 0.32 : 0.1, 8, dt);

    applyExpressionWeight('aa', sw.aa);
    applyExpressionWeight('oh', sw.oh);
    applyExpressionWeight('ou', sw.ou);
    applyExpressionWeight('ee', sw.ee);
    applyExpressionWeight('ih', sw.ih);
    applyExpressionWeight('blinkLeft', sw.blinkL);
    applyExpressionWeight('blinkRight', sw.blinkR);
    applyExpressionWeight('happy', sw.happy);
    applyExpressionWeight('relaxed', sw.relaxed);

    // 3. Relaxed arms + natural organic breathing (zero T-pose drift)
    const breath = Math.sin(elapsed * 1.85);
    const { left: leftSign, right: rightSign } = armSignRef.current;

    if (bones.leftUpperArm) {
      bones.leftUpperArm.rotation.z = leftSign * (1.18 + breath * 0.022);
      bones.leftUpperArm.rotation.x = 0.08 + Math.sin(elapsed * 1.1) * 0.015;
    }
    if (bones.rightUpperArm) {
      bones.rightUpperArm.rotation.z = rightSign * (1.18 + breath * 0.022);
      bones.rightUpperArm.rotation.x = 0.08 + Math.cos(elapsed * 1.1) * 0.015;
    }
    if (bones.chest) {
      bones.chest.rotation.x = THREE.MathUtils.damp(bones.chest.rotation.x, breath * 0.018, 6, dt);
    }

    // 4. Hierarchical Eye-First Tracking + Timed Card Glance + Speech Cadence Nods
    const isGlancingAtCard = nowMs < glanceUntilRef.current;
    const ptr = pointerNdcRef.current;

    if (lookAtTargetRef.current) {
      if (isGlancingAtCard) {
        _lookTargetDesired.set(-0.58, headHitCenter[1] - 0.05, 1.8);
      } else {
        _lookTargetDesired.set(
          THREE.MathUtils.clamp(ptr.x * 0.72, -0.75, 0.75),
          headHitCenter[1] + THREE.MathUtils.clamp(ptr.y * 0.36, -0.35, 0.35),
          2.1,
        );
      }
      lookAtTargetRef.current.position.x = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.x,
        _lookTargetDesired.x,
        14,
        dt,
      );
      lookAtTargetRef.current.position.y = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.y,
        _lookTargetDesired.y,
        14,
        dt,
      );
      lookAtTargetRef.current.position.z = THREE.MathUtils.damp(
        lookAtTargetRef.current.position.z,
        _lookTargetDesired.z,
        14,
        dt,
      );
    }

    const speechNod = lip.energy > 0.03 ? Math.sin(elapsed * 6.5) * 0.035 * lip.energy : 0;
    const speechTilt = lip.energy > 0.03 ? Math.sin(elapsed * 2.3) * 0.04 : 0;
    const touchBounce = isHeadTouched ? Math.sin(elapsed * 14) * 0.075 : 0;

    const desiredHeadYaw = isGlancingAtCard
      ? activeCameraYaw
      : THREE.MathUtils.clamp(ptr.x * 0.24, -0.26, 0.26);
    const desiredHeadPitch = isGlancingAtCard
      ? 0.04
      : THREE.MathUtils.clamp(-ptr.y * 0.14, -0.15, 0.15) + speechNod;
    const desiredHeadRoll = isHeadTouched
      ? 0.11 + touchBounce
      : isGlancingAtCard
        ? 0.075
        : speechTilt;

    if (bones.head) {
      bones.head.rotation.y = THREE.MathUtils.damp(bones.head.rotation.y, desiredHeadYaw * 0.65, 5.5, dt);
      bones.head.rotation.x = THREE.MathUtils.damp(bones.head.rotation.x, desiredHeadPitch * 0.65, 6.5, dt);
      bones.head.rotation.z = THREE.MathUtils.damp(bones.head.rotation.z, desiredHeadRoll, 7.5, dt);
    }
    if (bones.neck) {
      bones.neck.rotation.y = THREE.MathUtils.damp(bones.neck.rotation.y, desiredHeadYaw * 0.35, 5.5, dt);
      bones.neck.rotation.x = THREE.MathUtils.damp(bones.neck.rotation.x, desiredHeadPitch * 0.35, 6.5, dt);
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

  if (!loadedRoot) return null;

  return (
    <group>
      <primitive object={loadedRoot} />
      {/* Invisible head + cat-ear raycasting proxy for playful touch easter egg */}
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
  );
}
