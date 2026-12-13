import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AvatarLoadStatus, CameraMode, LipSyncFrame } from '../types/presenter';
import { AvatarHead, type FramingMetrics } from './AvatarHead';

interface Scene3DProps {
  cameraMode: CameraMode;
  accentColor: string;
  activeGlanceToken: number;
  activeCameraYaw: number;
  isGreetingBoost: boolean;
  sampleLipSync: () => LipSyncFrame;
  onHeadTouch: () => void;
  onAvatarStatusChange: (status: AvatarLoadStatus) => void;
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
    scene.environmentIntensity = 0.38;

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

  useFrame((_state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const lip = sampleLipSync();

    // Smoothly damp camera distance between Close-Up Portrait (0.96m) and Upper-Body (1.62m)
    const targetZ = cameraMode === 'portrait' ? 0.96 : 1.62;
    const targetY = cameraMode === 'portrait' ? framing.targetY : framing.targetY - 0.14;
    const camX = -0.06; // subtle optical offset balancing the right-side showcase card

    _desiredCamPos.set(camX, targetY + 0.02, targetZ);
    camera.position.x = THREE.MathUtils.damp(camera.position.x, _desiredCamPos.x, 6, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, _desiredCamPos.y, 6, dt);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, _desiredCamPos.z, 6, dt);

    _lookAtVec.set(camX * 0.5, targetY, 0);
    camera.lookAt(_lookAtVec);

    // Voice-reactive studio rim light color + intensity coupling
    _desiredRimColor.set(accentColor || '#f59e0b');
    if (rimLightRef.current) {
      rimLightRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-5 * dt));
      const desiredIntensity = 1.85 + lip.energy * 0.95;
      rimLightRef.current.intensity = THREE.MathUtils.damp(
        rimLightRef.current.intensity,
        desiredIntensity,
        14,
        dt,
      );
    }

    if (floorRingMatRef.current) {
      floorRingMatRef.current.color.lerp(_desiredRimColor, 1 - Math.exp(-5 * dt));
      floorRingMatRef.current.opacity = 0.14 + lip.energy * 0.18;
    }
  });

  return (
    <>
      <hemisphereLight args={['#a5c4e8', '#090a10', 0.48]} />
      {/* Warm soft key light (front-upper-right) */}
      <directionalLight
        position={[1.8, 2.5, 2.2]}
        color="#fff5e8"
        intensity={2.1}
        castShadow={!isSoftwareGl}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-bias={-0.0005}
      />
      {/* Cool studio fill light (left) */}
      <directionalLight position={[-2.2, 1.4, 1.6]} color="#93c5fd" intensity={0.75} />
      {/* Dynamic voice-reactive accent rim light behind cat ears & silhouette */}
      <directionalLight
        ref={rimLightRef}
        position={[-0.6, 2.1, -1.9]}
        color={accentColor}
        intensity={1.85}
      />

      {/* Minimal obsidian optical stage plinth ring for spatial depth */}
      <group position={[0, 0.005, 0]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow={!isSoftwareGl}>
          <circleGeometry args={[1.35, 64]} />
          <meshStandardMaterial
            color="#07080d"
            roughness={0.55}
            metalness={0.35}
            transparent
            opacity={0.78}
          />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
          <ringGeometry args={[0.74, 0.755, 72]} />
          <meshBasicMaterial
            ref={floorRingMatRef}
            color={accentColor}
            transparent
            opacity={0.16}
            depthWrite={false}
          />
        </mesh>
      </group>
    </>
  );
}

export function Scene3D({
  cameraMode,
  accentColor,
  activeGlanceToken,
  activeCameraYaw,
  isGreetingBoost,
  sampleLipSync,
  onHeadTouch,
  onAvatarStatusChange,
}: Scene3DProps) {
  const isSoftwareGl = useMemo(() => detectSoftwareWebGL(), []);
  const [contextLost, setContextLost] = useState(false);
  const [framing, setFraming] = useState<FramingMetrics>({
    headY: 1.38,
    maxY: 1.62,
    chestY: 1.15,
    targetY: 1.46,
    headroomHeight: 0.28,
  });

  const handleFramingReady = useCallback((metrics: FramingMetrics) => {
    setFraming(metrics);
  }, []);

  if (contextLost) {
    return (
      <div
        className="absolute inset-0 flex items-center justify-center bg-[#050507]"
        data-testid="scene-webgl-fallback"
      >
        <p className="text-sm text-zinc-400">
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
          'radial-gradient(circle at 46% 42%, #13141c 0%, #07070b 58%, #030304 100%)',
      }}
    >
      <Canvas
        shadows={!isSoftwareGl}
        dpr={isSoftwareGl ? 1 : [1, 2]}
        frameloop={isSoftwareGl ? 'demand' : 'always'}
        camera={{ fov: 30, near: 0.05, far: 40, position: [-0.06, 1.44, 1.25] }}
        gl={{
          antialias: !isSoftwareGl,
          alpha: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.08,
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
          onHeadTouch={onHeadTouch}
          onStatusChange={onAvatarStatusChange}
          onFramingReady={handleFramingReady}
        />
      </Canvas>
    </div>
  );
}
