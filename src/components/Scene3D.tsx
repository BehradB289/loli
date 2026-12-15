import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AgentLiveStatus, AvatarLoadStatus, CameraMode, LipSyncFrame } from '../types/presenter';
import { computeSpaciousCameraDistance } from '../lib/vrmResolver';
import {
  AUTUMN_LEAF_PALETTE,
  generateFallingLeaves,
  generateRainDrops,
  generateRainRipples,
  generateSettledLeaves,
  getAutumnSceneTheme,
  stepFallingLeaf,
  stepRainDrop,
  type ThemeMode,
} from '../lib/autumnAtmosphere';
import { AvatarHead, type ActionCommand, type FramingMetrics } from './AvatarHead';

interface Scene3DProps {
  theme: ThemeMode;
  cameraMode: CameraMode;
  accentColor: string;
  activeGlanceToken: number;
  isGreetingBoost: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  autonomousMode: boolean;
  actionCommand: ActionCommand | null;
  sampleLipSync: () => LipSyncFrame;
  onHeadTouch: () => void;
  onAvatarStatusChange: (status: AvatarLoadStatus) => void;
  onLiveStatusChange?: (status: AgentLiveStatus) => void;
}

function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr);
  } catch {
    return false;
  }
}

/** Procedural 256x256 autumn maple leaf texture with veins & delicate stem (zero external assets). */
function createAutumnLeafTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(size / 2, size / 2 + 10);

  // Graceful 5-lobe maple leaf silhouette
  const grad = ctx.createRadialGradient(0, -10, 12, 0, -10, 108);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.68, '#fff7ed');
  grad.addColorStop(1, '#e7d5c0');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 82); // base near stem
  // Right lower lobe
  ctx.quadraticCurveTo(38, 72, 64, 52);
  ctx.quadraticCurveTo(48, 36, 54, 24);
  // Right middle lobe
  ctx.quadraticCurveTo(86, 18, 106, -10);
  ctx.quadraticCurveTo(78, -22, 62, -32);
  // Right upper lobe
  ctx.quadraticCurveTo(72, -62, 54, -84);
  ctx.quadraticCurveTo(32, -66, 22, -56);
  // Central crown tip
  ctx.quadraticCurveTo(14, -92, 0, -112);
  ctx.quadraticCurveTo(-14, -92, -22, -56);
  // Left upper lobe
  ctx.quadraticCurveTo(-32, -66, -54, -84);
  ctx.quadraticCurveTo(-72, -62, -62, -32);
  // Left middle lobe
  ctx.quadraticCurveTo(-78, -22, -106, -10);
  ctx.quadraticCurveTo(-86, 18, -54, 24);
  // Left lower lobe
  ctx.quadraticCurveTo(-48, 36, -64, 52);
  ctx.quadraticCurveTo(-38, 72, 0, 82);
  ctx.closePath();
  ctx.fill();

  // Delicate autumn leaf veins & short petiole stem
  ctx.strokeStyle = 'rgba(130, 62, 16, 0.32)';
  ctx.lineCap = 'round';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(0, 108);
  ctx.lineTo(0, -96);
  ctx.stroke();

  ctx.lineWidth = 2.0;
  const veins: Array<[number, number, number, number]> = [
    [0, 56, 46, 44],
    [0, 56, -46, 44],
    [0, 18, 84, -8],
    [0, 18, -84, -8],
    [0, -24, 46, -70],
    [0, -24, -46, -70],
  ];
  for (const [x1, y1, x2, y2] of veins) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  ctx.restore();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Organic cupped 3D leaf blade so falling autumn leaves catch real directional light. */
function createCurvedLeafGeometry(): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(0.115, 0.132, 3, 4);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const cupZ = -0.22 * (x * x) * 14 + Math.sin(y * 19) * 0.008;
    pos.setZ(i, cupZ);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Procedural zero-404 studio environment reflection map via RoomEnvironment. */
function StudioEnvironment({ theme }: { theme: ThemeMode }) {
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    return () => {
      scene.environment = null;
      envTex.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

  useEffect(() => {
    scene.environmentIntensity = theme === 'light' ? 0.65 : 0.45;
  }, [scene, theme]);

  return null;
}

/** Software-WebGL paced frame scheduler so headless Chromium never starves the main thread. */
function SoftwareRenderPacer({ isSoftwareGl }: { isSoftwareGl: boolean }) {
  const { gl, invalidate } = useThree();

  useEffect(() => {
    if (!isSoftwareGl) return;
    let alive = true;
    let timerId = 0;

    const scheduleNext = () => {
      if (!alive) return;
      const ctx = gl.getContext() as WebGL2RenderingContext | null;
      if (ctx && typeof ctx.fenceSync === 'function') {
        const sync = ctx.fenceSync(ctx.SYNC_GPU_COMMANDS_COMPLETE, 0);
        ctx.flush();
        const poll = () => {
          if (!alive) {
            if (sync) ctx.deleteSync(sync);
            return;
          }
          const status = sync ? ctx.getSyncParameter(sync, ctx.SYNC_STATUS) : ctx.SIGNALED;
          if (status === ctx.UNSIGNALED) {
            timerId = window.setTimeout(poll, 8);
          } else {
            if (sync) ctx.deleteSync(sync);
            timerId = window.setTimeout(() => {
              if (!alive) return;
              invalidate();
              scheduleNext();
            }, 90);
          }
        };
        timerId = window.setTimeout(poll, 8);
      } else {
        timerId = window.setTimeout(() => {
          if (!alive) return;
          invalidate();
          scheduleNext();
        }, 120);
      }
    };

    invalidate();
    scheduleNext();

    return () => {
      alive = false;
      window.clearTimeout(timerId);
    };
  }, [gl, invalidate, isSoftwareGl]);

  return null;
}

const FALLING_LEAF_COUNT = 88;
const SETTLED_LEAF_COUNT = 26;
const RAIN_DROP_COUNT = 190;
const RAIN_RIPPLE_COUNT = 20;

const _leafDummy = new THREE.Object3D();
const _rainDummy = new THREE.Object3D();
const _rippleDummy = new THREE.Object3D();
const _tempColor = new THREE.Color();

/** Gently falling golden-yellow & vibrant orange autumn leaves + settled floor leaves (2 draw calls). */
function AutumnLeavesRain({ theme }: { theme: ThemeMode }) {
  const fallingRef = useRef<THREE.InstancedMesh | null>(null);
  const settledRef = useRef<THREE.InstancedMesh | null>(null);

  const leafTexture = useMemo(() => createAutumnLeafTexture(), []);
  const leafGeometry = useMemo(() => createCurvedLeafGeometry(), []);
  const leavesRef = useRef(generateFallingLeaves(FALLING_LEAF_COUNT));
  const settledSeeds = useMemo(() => generateSettledLeaves(SETTLED_LEAF_COUNT), []);

  useEffect(() => {
    return () => {
      leafTexture?.dispose();
      leafGeometry.dispose();
    };
  }, [leafGeometry, leafTexture]);

  useEffect(() => {
    const falling = fallingRef.current;
    const settled = settledRef.current;

    if (falling) {
      for (let i = 0; i < FALLING_LEAF_COUNT; i++) {
        _tempColor.set(AUTUMN_LEAF_PALETTE[leavesRef.current[i].colorIndex]);
        falling.setColorAt(i, _tempColor);
      }
      if (falling.instanceColor) falling.instanceColor.needsUpdate = true;
    }

    if (settled) {
      for (let i = 0; i < SETTLED_LEAF_COUNT; i++) {
        const s = settledSeeds[i];
        _leafDummy.position.set(s.x, s.y, s.z);
        _leafDummy.rotation.set(-Math.PI / 2 + s.tiltX, s.rotY, s.tiltZ);
        _leafDummy.scale.setScalar(s.scale);
        _leafDummy.updateMatrix();
        settled.setMatrixAt(i, _leafDummy.matrix);
        _tempColor.set(AUTUMN_LEAF_PALETTE[s.colorIndex]);
        settled.setColorAt(i, _tempColor);
      }
      settled.instanceMatrix.needsUpdate = true;
      if (settled.instanceColor) settled.instanceColor.needsUpdate = true;
    }
  }, [settledSeeds]);

  useFrame((state, rawDelta) => {
    const falling = fallingRef.current;
    if (!falling) return;
    const dt = Math.min(rawDelta, 0.05);
    const elapsed = state.clock.getElapsedTime();
    const list = leavesRef.current;

    for (let i = 0; i < FALLING_LEAF_COUNT; i++) {
      const leaf = list[i];
      const pose = stepFallingLeaf(leaf, dt, elapsed);
      _leafDummy.position.set(pose.x, pose.y, pose.z);
      _leafDummy.rotation.set(pose.rotX, pose.rotY, pose.rotZ);
      _leafDummy.scale.setScalar(leaf.scale);
      _leafDummy.updateMatrix();
      falling.setMatrixAt(i, _leafDummy.matrix);
    }
    falling.instanceMatrix.needsUpdate = true;
  });

  if (!leafTexture) return null;

  return (
    <>
      <instancedMesh
        ref={fallingRef}
        args={[leafGeometry, undefined, FALLING_LEAF_COUNT]}
        frustumCulled={false}
      >
        <meshStandardMaterial
          map={leafTexture}
          alphaTest={0.28}
          side={THREE.DoubleSide}
          roughness={0.52}
          metalness={0.04}
          emissive={theme === 'dark' ? '#9a3412' : '#7c2d12'}
          emissiveIntensity={theme === 'dark' ? 0.24 : 0.06}
        />
      </instancedMesh>

      <instancedMesh
        ref={settledRef}
        args={[leafGeometry, undefined, SETTLED_LEAF_COUNT]}
        frustumCulled={false}
      >
        <meshStandardMaterial
          map={leafTexture}
          alphaTest={0.28}
          side={THREE.DoubleSide}
          roughness={0.62}
          metalness={0.05}
          emissive={theme === 'dark' ? '#7c2d12' : '#000000'}
          emissiveIntensity={theme === 'dark' ? 0.14 : 0}
        />
      </instancedMesh>
    </>
  );
}

/** Delicate, soothing autumn drizzle streaks + soft ground puddle ripples (2 draw calls total). */
function GentleAutumnRain({ theme }: { theme: ThemeMode }) {
  const rainRef = useRef<THREE.InstancedMesh | null>(null);
  const rippleRef = useRef<THREE.InstancedMesh | null>(null);
  const rainMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const rippleMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  const dropsRef = useRef(generateRainDrops(RAIN_DROP_COUNT));
  const ripples = useMemo(() => generateRainRipples(RAIN_RIPPLE_COUNT), []);
  const sceneTheme = getAutumnSceneTheme(theme);

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const t = state.clock.getElapsedTime();

    const rainMesh = rainRef.current;
    if (rainMesh) {
      const drops = dropsRef.current;
      for (let i = 0; i < RAIN_DROP_COUNT; i++) {
        const d = drops[i];
        stepRainDrop(d, dt);
        _rainDummy.position.set(d.x, d.y, d.z);
        _rainDummy.rotation.set(0, 0, -0.078);
        _rainDummy.scale.set(1, d.length, 1);
        _rainDummy.updateMatrix();
        rainMesh.setMatrixAt(i, _rainDummy.matrix);
      }
      rainMesh.instanceMatrix.needsUpdate = true;
    }

    const rippleMesh = rippleRef.current;
    if (rippleMesh) {
      for (let i = 0; i < RAIN_RIPPLE_COUNT; i++) {
        const r = ripples[i];
        const cycle = ((t / r.period) + r.phase) % 1;
        // Ease-out expansion and shrink cleanly at end of life
        const scale = cycle < 0.85 ? (0.18 + cycle * 1.15) * r.maxScale : 0.0001;
        _rippleDummy.position.set(r.x, 0.011, r.z);
        _rippleDummy.rotation.set(-Math.PI / 2, 0, 0);
        _rippleDummy.scale.setScalar(scale);
        _rippleDummy.updateMatrix();
        rippleMesh.setMatrixAt(i, _rippleDummy.matrix);
      }
      rippleMesh.instanceMatrix.needsUpdate = true;
    }

    if (rainMatRef.current) {
      _tempColor.set(sceneTheme.rainColor);
      rainMatRef.current.color.lerp(_tempColor, 1 - Math.exp(-5 * dt));
      rainMatRef.current.opacity = THREE.MathUtils.damp(
        rainMatRef.current.opacity,
        sceneTheme.rainOpacity,
        5,
        dt,
      );
    }

    if (rippleMatRef.current) {
      _tempColor.set(sceneTheme.rippleColor);
      rippleMatRef.current.color.lerp(_tempColor, 1 - Math.exp(-5 * dt));
      rippleMatRef.current.opacity = THREE.MathUtils.damp(
        rippleMatRef.current.opacity,
        sceneTheme.rippleOpacity,
        5,
        dt,
      );
    }
  });

  return (
    <>
      <instancedMesh
        ref={rainRef}
        args={[undefined, undefined, RAIN_DROP_COUNT]}
        frustumCulled={false}
      >
        <cylinderGeometry args={[0.0013, 0.0022, 1, 4]} />
        <meshBasicMaterial
          ref={rainMatRef}
          color={sceneTheme.rainColor}
          transparent
          opacity={sceneTheme.rainOpacity}
          depthWrite={false}
        />
      </instancedMesh>

      <instancedMesh
        ref={rippleRef}
        args={[undefined, undefined, RAIN_RIPPLE_COUNT]}
        frustumCulled={false}
      >
        <ringGeometry args={[0.92, 1.0, 28]} />
        <meshBasicMaterial
          ref={rippleMatRef}
          color={sceneTheme.rippleColor}
          transparent
          opacity={sceneTheme.rippleOpacity}
          depthWrite={false}
        />
      </instancedMesh>
    </>
  );
}

const _desiredRimColor = new THREE.Color();
const _desiredTargetColor = new THREE.Color();
const _desiredCamPos = new THREE.Vector3();
const _lookAtVec = new THREE.Vector3();

function StudioRigAndCamera({
  theme,
  cameraMode,
  accentColor,
  framing,
  sampleLipSync,
  isSoftwareGl,
}: {
  theme: ThemeMode;
  cameraMode: CameraMode;
  accentColor: string;
  framing: FramingMetrics;
  sampleLipSync: () => LipSyncFrame;
  isSoftwareGl: boolean;
}) {
  const { camera, scene } = useThree();
  const fogRef = useRef<THREE.FogExp2 | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const floorMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const daisMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const shadowMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const floorRingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const outerRingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const backHaloMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const pointerParallaxRef = useRef({ x: 0, y: 0 });

  const sceneTheme = useMemo(() => getAutumnSceneTheme(theme), [theme]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      pointerParallaxRef.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerParallaxRef.current.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // Soft procedural radial contact shadow texture
  const contactShadowTex = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(56, 24, 8, 0.65)');
    grad.addColorStop(0.55, 'rgba(56, 24, 8, 0.22)');
    grad.addColorStop(1, 'rgba(56, 24, 8, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, []);

  useEffect(() => {
    return () => {
      contactShadowTex?.dispose();
    };
  }, [contactShadowTex]);

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const t = state.clock.getElapsedTime();
    const lip = sampleLipSync();
    const colorLerp = 1 - Math.exp(-5.0 * dt);

    const h = Math.max(0.6, framing.modelHeight || 1.45);
    const targetZ = computeSpaciousCameraDistance(h, 32, cameraMode);

    const baseLookY =
      cameraMode === 'portrait'
        ? framing.chestY + (framing.maxY - framing.chestY) * 0.52
        : h * 0.52;

    const parallaxX = pointerParallaxRef.current.x * 0.08;
    const parallaxY = -pointerParallaxRef.current.y * 0.04;
    _desiredCamPos.set(
      parallaxX + Math.sin(t * 0.35) * 0.015,
      baseLookY + 0.03 + parallaxY + Math.cos(t * 0.42) * 0.012,
      targetZ,
    );

    camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredCamPos.x, 3.8, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredCamPos.y, 3.8, dt);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredCamPos.z, 3.8, dt);

    _lookAtVec.set(0, baseLookY, 0);
    camera.lookAt(_lookAtVec);

    // Smoothly transition fog, lights, and stage materials between Light and Dark autumn themes
    if (fogRef.current) {
      _desiredTargetColor.set(sceneTheme.fogColor);
      fogRef.current.color.lerp(_desiredTargetColor, colorLerp);
      fogRef.current.density = THREE.MathUtils.damp(fogRef.current.density, sceneTheme.fogDensity, 5, dt);
      if (scene.fog !== fogRef.current) scene.fog = fogRef.current;
    }

    if (hemiLightRef.current) {
      _desiredTargetColor.set(sceneTheme.hemiSky);
      hemiLightRef.current.color.lerp(_desiredTargetColor, colorLerp);
      _desiredTargetColor.set(sceneTheme.hemiGround);
      hemiLightRef.current.groundColor.lerp(_desiredTargetColor, colorLerp);
      hemiLightRef.current.intensity = THREE.MathUtils.damp(
        hemiLightRef.current.intensity,
        sceneTheme.hemiIntensity,
        5,
        dt,
      );
    }

    if (keyLightRef.current) {
      _desiredTargetColor.set(sceneTheme.keyColor);
      keyLightRef.current.color.lerp(_desiredTargetColor, colorLerp);
      keyLightRef.current.intensity = THREE.MathUtils.damp(
        keyLightRef.current.intensity,
        sceneTheme.keyIntensity,
        5,
        dt,
      );
    }

    if (fillLightRef.current) {
      _desiredTargetColor.set(sceneTheme.fillColor);
      fillLightRef.current.color.lerp(_desiredTargetColor, colorLerp);
      fillLightRef.current.intensity = THREE.MathUtils.damp(
        fillLightRef.current.intensity,
        sceneTheme.fillIntensity,
        5,
        dt,
      );
    }

    _desiredRimColor.set(accentColor || sceneTheme.rimColor);
    if (rimLightRef.current) {
      rimLightRef.current.color.lerp(_desiredRimColor, colorLerp);
      const desiredIntensity = sceneTheme.rimIntensity + lip.energy * 0.9;
      rimLightRef.current.intensity = THREE.MathUtils.damp(
        rimLightRef.current.intensity,
        desiredIntensity,
        10,
        dt,
      );
    }

    if (floorMatRef.current) {
      _desiredTargetColor.set(sceneTheme.floorColor);
      floorMatRef.current.color.lerp(_desiredTargetColor, colorLerp);
    }

    if (daisMatRef.current) {
      _desiredTargetColor.set(sceneTheme.daisColor);
      daisMatRef.current.color.lerp(_desiredTargetColor, colorLerp);
    }

    if (shadowMatRef.current) {
      shadowMatRef.current.opacity = THREE.MathUtils.damp(
        shadowMatRef.current.opacity,
        sceneTheme.shadowOpacity,
        5,
        dt,
      );
    }

    if (floorRingMatRef.current) {
      _desiredTargetColor.set(sceneTheme.ringColor);
      floorRingMatRef.current.color.lerp(_desiredTargetColor, colorLerp);
      floorRingMatRef.current.opacity = sceneTheme.ringOpacityBase + lip.energy * 0.22;
    }

    if (outerRingMatRef.current) {
      _desiredTargetColor.set(sceneTheme.ringColor);
      outerRingMatRef.current.color.lerp(_desiredTargetColor, colorLerp);
      outerRingMatRef.current.opacity = 0.12 + lip.energy * 0.12;
    }

    if (backHaloMatRef.current) {
      _desiredTargetColor.set(sceneTheme.ringColor);
      backHaloMatRef.current.color.lerp(_desiredTargetColor, colorLerp);
      backHaloMatRef.current.opacity = (theme === 'light' ? 0.09 : 0.065) + lip.energy * 0.08;
    }
  });

  return (
    <>
      <fogExp2 ref={fogRef} attach="fog" args={[sceneTheme.fogColor, sceneTheme.fogDensity]} />

      {/* Warm autumn sky-to-stone hemisphere bounce */}
      <hemisphereLight
        ref={hemiLightRef}
        args={[sceneTheme.hemiSky, sceneTheme.hemiGround, sceneTheme.hemiIntensity]}
      />

      {/* Golden autumn key light flattering Luna's hair and anime shading */}
      <directionalLight
        ref={keyLightRef}
        position={[2.1, 2.9, 2.6]}
        color={sceneTheme.keyColor}
        intensity={sceneTheme.keyIntensity}
        castShadow={!isSoftwareGl}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-bias={-0.0005}
      />

      {/* Soft amber-peach left fill light */}
      <directionalLight
        ref={fillLightRef}
        position={[-2.4, 1.6, 1.9]}
        color={sceneTheme.fillColor}
        intensity={sceneTheme.fillIntensity}
      />

      {/* Dynamic voice-reactive autumn orange rim light */}
      <directionalLight
        ref={rimLightRef}
        position={[-0.7, 2.2, -2.0]}
        color={sceneTheme.rimColor}
        intensity={sceneTheme.rimIntensity}
      />

      {/* Wet Rain-Kissed Autumn Grounding Dais + Contact Shadow + Subtle Orange Halo Rings */}
      <group position={[0, 0, 0]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.015, 0]} receiveShadow={!isSoftwareGl}>
          <circleGeometry args={[60, 64]} />
          <meshStandardMaterial
            ref={floorMatRef}
            color={sceneTheme.floorColor}
            roughness={0.58}
            metalness={0.14}
          />
        </mesh>

        {/* Smooth wet autumn stone stage dais */}
        <mesh position={[0, -0.006, 0]} receiveShadow={!isSoftwareGl}>
          <cylinderGeometry args={[1.65, 1.78, 0.02, 72]} />
          <meshStandardMaterial
            ref={daisMatRef}
            color={sceneTheme.daisColor}
            roughness={0.34}
            metalness={0.2}
          />
        </mesh>

        {/* Soft procedural contact shadow directly beneath Luna */}
        {contactShadowTex && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
            <planeGeometry args={[1.2, 1.2]} />
            <meshBasicMaterial
              ref={shadowMatRef}
              map={contactShadowTex}
              transparent
              opacity={sceneTheme.shadowOpacity}
              depthWrite={false}
            />
          </mesh>
        )}

        {/* Inner autumn-orange architectural ring */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.008, 0]}>
          <ringGeometry args={[0.92, 0.945, 72]} />
          <meshBasicMaterial
            ref={floorRingMatRef}
            color={sceneTheme.ringColor}
            transparent
            opacity={sceneTheme.ringOpacityBase}
            depthWrite={false}
          />
        </mesh>

        {/* Outer soft accent ring */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.007, 0]}>
          <ringGeometry args={[1.56, 1.58, 72]} />
          <meshBasicMaterial
            ref={outerRingMatRef}
            color={sceneTheme.ringColor}
            transparent
            opacity={0.12}
            depthWrite={false}
          />
        </mesh>

        {/* Delicate warm autumn sun/lantern halo behind Luna */}
        <mesh position={[0, 1.15, -1.65]}>
          <ringGeometry args={[1.04, 1.075, 72]} />
          <meshBasicMaterial
            ref={backHaloMatRef}
            color={sceneTheme.ringColor}
            transparent
            opacity={0.09}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      </group>

      <AutumnLeavesRain theme={theme} />
      <GentleAutumnRain theme={theme} />
    </>
  );
}

export function Scene3D({
  theme,
  cameraMode,
  accentColor,
  activeGlanceToken,
  isGreetingBoost,
  isSpeaking,
  isThinking,
  autonomousMode,
  actionCommand,
  sampleLipSync,
  onHeadTouch,
  onAvatarStatusChange,
  onLiveStatusChange,
}: Scene3DProps) {
  const isSoftwareGl = useMemo(() => detectSoftwareWebGL(), []);
  const [contextLost, setContextLost] = useState(false);
  const [framing, setFraming] = useState<FramingMetrics>({
    headY: 1.18,
    maxY: 1.45,
    chestY: 0.92,
    targetY: 1.24,
    headroomHeight: 0.28,
    modelHeight: 1.45,
  });

  const sceneTheme = useMemo(() => getAutumnSceneTheme(theme), [theme]);

  const handleFramingReady = useCallback((metrics: FramingMetrics) => {
    setFraming(metrics);
  }, []);

  if (contextLost) {
    return (
      <div
        className="absolute inset-0 flex items-center justify-center bg-orange-50 dark:bg-[#150b08]"
        data-testid="scene-webgl-fallback"
      >
        <p className="text-sm text-stone-700 dark:text-orange-100/80">
          ارتباط گرافیکی سه‌بعدی موقتاً قطع شد. لطفاً صفحه را تازه‌سازی کنید.
        </p>
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0 z-0 transition-colors duration-500"
      data-testid="scene-3d-stage"
      style={{
        background: sceneTheme.stageGradientCss,
      }}
    >
      <Canvas
        shadows={!isSoftwareGl}
        dpr={isSoftwareGl ? 1 : [1, 2]}
        frameloop={isSoftwareGl ? 'demand' : 'always'}
        camera={{ fov: 32, near: 0.05, far: 50, position: [0, 0.85, 3.2] }}
        gl={{
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.1,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
        onCreated={({ gl }) => {
          const dom = gl.domElement;
          dom.addEventListener('webglcontextlost', (ev) => {
            ev.preventDefault();
            setContextLost(true);
          });
          dom.addEventListener('webglcontextrestored', () => {
            setContextLost(false);
          });
        }}
      >
        <StudioEnvironment theme={theme} />
        <SoftwareRenderPacer isSoftwareGl={isSoftwareGl} />
        <StudioRigAndCamera
          theme={theme}
          cameraMode={cameraMode}
          accentColor={accentColor}
          framing={framing}
          sampleLipSync={sampleLipSync}
          isSoftwareGl={isSoftwareGl}
        />
        <AvatarHead
          sampleLipSync={sampleLipSync}
          activeGlanceToken={activeGlanceToken}
          activeCameraYaw={0}
          isGreetingBoost={isGreetingBoost}
          isSpeaking={isSpeaking}
          isThinking={isThinking}
          autonomousMode={autonomousMode}
          isShowcaseOpen={false}
          actionCommand={actionCommand}
          onHeadTouch={onHeadTouch}
          onStatusChange={onAvatarStatusChange}
          onFramingReady={handleFramingReady}
          onLiveStatusChange={onLiveStatusChange}
        />
      </Canvas>
    </div>
  );
}
