import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AgentLiveStatus, AvatarLoadStatus, CameraMode, LipSyncFrame } from '../types/presenter';
import { computeSpaciousCameraDistance } from '../lib/vrmResolver';
import { AvatarHead, type ActionCommand, type FramingMetrics } from './AvatarHead';

interface Scene3DProps {
  cameraMode: CameraMode;
  accentColor: string;
  activeGlanceToken: number;
  activeCameraYaw: number;
  isGreetingBoost: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  autonomousMode: boolean;
  isShowcaseOpen: boolean;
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

/** Procedural zero-404 studio environment reflection map via RoomEnvironment. */
function StudioEnvironment() {
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.52;

    return () => {
      scene.environment = null;
      envTex.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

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

const MOTE_COUNT = 44;
const _moteDummy = new THREE.Object3D();

/** Soulful floating golden-peach & rose-amber atmospheric light motes (1 draw call via InstancedMesh). */
function SanctuaryFireflyMotes() {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);

  const motes = useMemo(() => {
    const list: Array<{
      radius: number;
      angle: number;
      speed: number;
      baseY: number;
      bobAmp: number;
      bobFreq: number;
      scale: number;
      phase: number;
    }> = [];
    for (let i = 0; i < MOTE_COUNT; i++) {
      const t = (i + 0.5) / MOTE_COUNT;
      const angle = i * 2.3999632; // golden angle spiral distribution
      const radius = 1.15 + (i % 6) * 0.24;
      const baseY = 0.28 + t * 2.1;
      list.push({
        radius,
        angle,
        speed: (0.035 + (i % 5) * 0.014) * (i % 2 === 0 ? 1 : -1),
        baseY,
        bobAmp: 0.07 + (i % 4) * 0.035,
        bobFreq: 0.45 + (i % 6) * 0.14,
        scale: 0.008 + (i % 4) * 0.0032,
        phase: i * 1.17,
      });
    }
    return list;
  }, []);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const warmPalette = [
      new THREE.Color('#ffd6a5'), // warm lantern peach
      new THREE.Color('#fda4af'), // cozy sakura rose
      new THREE.Color('#fde68a'), // golden dust
      new THREE.Color('#fbcfe8'), // soft twilight blossom
    ];
    for (let i = 0; i < MOTE_COUNT; i++) {
      mesh.setColorAt(i, warmPalette[i % warmPalette.length]);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, []);

  useFrame((state) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const t = state.clock.getElapsedTime();

    for (let i = 0; i < MOTE_COUNT; i++) {
      const m = motes[i];
      const a = m.angle + t * m.speed;
      const x = Math.cos(a) * m.radius;
      const z = Math.sin(a) * m.radius * 0.65 - 1.25;
      const y = m.baseY + Math.sin(t * m.bobFreq + m.phase) * m.bobAmp;
      const pulse = 0.72 + 0.28 * Math.sin(t * 1.6 + m.phase);

      _moteDummy.position.set(x, y, z);
      _moteDummy.scale.setScalar(m.scale * pulse);
      _moteDummy.updateMatrix();
      mesh.setMatrixAt(i, _moteDummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, MOTE_COUNT]} frustumCulled={false}>
      <sphereGeometry args={[1, 12, 12]} />
      <meshBasicMaterial transparent opacity={0.56} depthWrite={false} blending={THREE.AdditiveBlending} />
    </instancedMesh>
  );
}

const _desiredRimColor = new THREE.Color();
const _desiredCamPos = new THREE.Vector3();
const _lookAtVec = new THREE.Vector3();

function StudioRigAndCamera({
  cameraMode,
  accentColor,
  framing,
  sampleLipSync,
  isSoftwareGl,
}: {
  cameraMode: CameraMode;
  accentColor: string;
  framing: FramingMetrics;
  sampleLipSync: () => LipSyncFrame;
  isSoftwareGl: boolean;
}) {
  const { camera } = useThree();
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const floorRingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const outerRingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const backHaloMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const pointerParallaxRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      pointerParallaxRef.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerParallaxRef.current.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // Soft procedural radial contact shadow texture (zero external image files)
  const contactShadowTex = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(18, 10, 16, 0.58)');
    grad.addColorStop(0.55, 'rgba(18, 10, 16, 0.22)');
    grad.addColorStop(1, 'rgba(18, 10, 16, 0)');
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

    // Dynamic height-proportional spacious framing so chibi OR tall VRMs always have generous room!
    const h = Math.max(0.6, framing.modelHeight || 1.45);
    const targetZ = computeSpaciousCameraDistance(h, 32, cameraMode);

    // Center gracefully: full-stage frames entire body + cat ears; portrait frames upper chest to cat ears
    const baseLookY =
      cameraMode === 'portrait'
        ? framing.chestY + (framing.maxY - framing.chestY) * 0.52
        : h * 0.52;

    // Gentle optical parallax + subtle breathing float
    const parallaxX = pointerParallaxRef.current.x * 0.08;
    const parallaxY = -pointerParallaxRef.current.y * 0.04;
    const subtleOffsetX = cameraMode === 'portrait' ? 0.04 : 0.1;

    _desiredCamPos.set(
      subtleOffsetX + parallaxX + Math.sin(t * 0.35) * 0.025,
      baseLookY + 0.06 + parallaxY + Math.cos(t * 0.42) * 0.015,
      targetZ,
    );

    camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredCamPos.x, 3.8, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredCamPos.y, 3.8, dt);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredCamPos.z, 3.8, dt);

    _lookAtVec.set(subtleOffsetX * 0.55, baseLookY, 0);
    camera.lookAt(_lookAtVec);

    // Voice-reactive warm crimson-amber rim lighting harmonized with Luna's palette
    _desiredRimColor.set(accentColor || '#fb7185');
    if (rimLightRef.current) {
      rimLightRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-4.5 * dt));
      const desiredIntensity = 1.9 + lip.energy * 0.95;
      rimLightRef.current.intensity = THREE.MathUtils.damp(
        rimLightRef.current.intensity,
        desiredIntensity,
        12,
        dt,
      );
    }

    if (floorRingMatRef.current) {
      floorRingMatRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-4.5 * dt));
      floorRingMatRef.current.opacity = 0.24 + lip.energy * 0.22;
    }

    if (outerRingMatRef.current) {
      outerRingMatRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-3.5 * dt));
      outerRingMatRef.current.opacity = 0.1 + lip.energy * 0.12;
    }

    if (backHaloMatRef.current) {
      backHaloMatRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-3.5 * dt));
      backHaloMatRef.current.opacity = 0.055 + lip.energy * 0.075;
    }
  });

  return (
    <>
      <fogExp2 attach="fog" args={['#191420', 0.11]} />

      {/* Warm cozy twilight hemisphere fill — soft twilight sky above, warm mahogany wood bounce below */}
      <hemisphereLight args={['#dce6ff', '#3a2229', 0.88]} />

      {/* Warm sunset-ivory key light flattering auburn hair & anime skin */}
      <directionalLight
        position={[2.0, 2.8, 2.6]}
        color="#fff1e2"
        intensity={1.95}
        castShadow={!isSoftwareGl}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-bias={-0.0005}
      />

      {/* Soft sakura-rose fill light (left) for soulful warm depth */}
      <directionalLight position={[-2.4, 1.5, 1.8]} color="#f5c6d8" intensity={0.68} />

      {/* Dynamic voice-reactive warm rim light behind cat ears & hair */}
      <directionalLight
        ref={rimLightRef}
        position={[-0.7, 2.2, -2.0]}
        color={accentColor}
        intensity={1.9}
      />

      {/* Cozy Sanctuary Grounding Dais + Soft Contact Shadow + Architectural Glow Rings */}
      <group position={[0, 0, 0]}>
        {/* Outer seamless twilight studio floor fading into horizon fog */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.015, 0]} receiveShadow={!isSoftwareGl}>
          <circleGeometry args={[12, 64]} />
          <meshStandardMaterial color="#18131e" roughness={0.78} metalness={0.12} />
        </mesh>

        {/* Warm dark rosewood/slate sanctuary stage dais */}
        <mesh position={[0, -0.006, 0]} receiveShadow={!isSoftwareGl}>
          <cylinderGeometry args={[1.65, 1.78, 0.02, 72]} />
          <meshStandardMaterial color="#241a24" roughness={0.46} metalness={0.22} />
        </mesh>

        {/* Soft procedural contact shadow directly beneath Luna */}
        {contactShadowTex && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
            <planeGeometry args={[1.2, 1.2]} />
            <meshBasicMaterial map={contactShadowTex} transparent depthWrite={false} />
          </mesh>
        )}

        {/* Inner luminous sanctuary ring */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.008, 0]}>
          <ringGeometry args={[0.92, 0.945, 72]} />
          <meshBasicMaterial
            ref={floorRingMatRef}
            color={accentColor}
            transparent
            opacity={0.24}
            depthWrite={false}
          />
        </mesh>

        {/* Outer soft architectural accent ring */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.007, 0]}>
          <ringGeometry args={[1.56, 1.58, 72]} />
          <meshBasicMaterial
            ref={outerRingMatRef}
            color={accentColor}
            transparent
            opacity={0.1}
            depthWrite={false}
          />
        </mesh>

        {/* Delicate thin warm atmospheric halo ring behind Luna */}
        <mesh position={[0, 1.15, -1.65]}>
          <ringGeometry args={[1.04, 1.075, 72]} />
          <meshBasicMaterial
            ref={backHaloMatRef}
            color={accentColor}
            transparent
            opacity={0.055}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      </group>

      <SanctuaryFireflyMotes />
    </>
  );
}

export function Scene3D({
  cameraMode,
  accentColor,
  activeGlanceToken,
  activeCameraYaw,
  isGreetingBoost,
  isSpeaking,
  isThinking,
  autonomousMode,
  isShowcaseOpen,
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

  const handleFramingReady = useCallback((metrics: FramingMetrics) => {
    setFraming(metrics);
  }, []);

  if (contextLost) {
    return (
      <div
        className="absolute inset-0 flex items-center justify-center bg-[#15111b]"
        data-testid="scene-webgl-fallback"
      >
        <p className="text-sm text-zinc-300">
          ارتباط گرافیکی سه‌بعدی موقتاً قطع شد. لطفاً صفحه را تازه‌سازی کنید.
        </p>
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0 z-0"
      data-testid="scene-3d-stage"
      style={{
        background:
          'radial-gradient(ellipse at 44% 40%, #3a232d 0%, #221926 38%, #15121d 72%, #0d0b13 100%)',
      }}
    >
      <Canvas
        shadows={!isSoftwareGl}
        dpr={isSoftwareGl ? 1 : [1, 2]}
        frameloop={isSoftwareGl ? 'demand' : 'always'}
        camera={{ fov: 32, near: 0.05, far: 50, position: [0.1, 0.85, 3.2] }}
        gl={{
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.12,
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
        <StudioEnvironment />
        <SoftwareRenderPacer isSoftwareGl={isSoftwareGl} />
        <StudioRigAndCamera
          cameraMode={cameraMode}
          accentColor={accentColor}
          framing={framing}
          sampleLipSync={sampleLipSync}
          isSoftwareGl={isSoftwareGl}
        />
        <AvatarHead
          sampleLipSync={sampleLipSync}
          activeGlanceToken={activeGlanceToken}
          activeCameraYaw={activeCameraYaw}
          isGreetingBoost={isGreetingBoost}
          isSpeaking={isSpeaking}
          isThinking={isThinking}
          autonomousMode={autonomousMode}
          isShowcaseOpen={isShowcaseOpen}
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
