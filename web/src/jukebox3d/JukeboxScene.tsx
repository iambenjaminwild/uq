/**
 * JukeboxScene — the real-time 3D jukebox stage (lazy-loaded chunk).
 * Full-bleed canvas: the GLB cabinet (or procedural fallback), troika-text
 * selector strips, live displays, zone camera via drei CameraControls.
 * All audio/queue/transport logic stays in Jukebox.tsx; props mirror the
 * cabinet interface.
 */
import { Component, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { CameraControls, ContactShadows, Environment, Lightformer } from '@react-three/drei';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import type { JukeboxCabinetProps } from '../JukeboxCabinet';
import type { Song } from '../api';
import StageCanvas from '../three/StageCanvas';
import { pickTier, specFor } from '../three/quality';
import Cabinet from './Cabinet';
import GlbCabinet from './GlbCabinet';
import Mechanism from './Mechanism';
import Selector from './Selector';
import Displays from './Displays';
import { useJukeboxCamera, type ZoneName } from './useJukeboxCamera';
import { subscribeGlbRects, glbRectsVersion } from './selectorLayout';
import { usePart } from './parts';
import { useGLTF } from '@react-three/drei';
import {
  GLB_SEL, GLB_DISP, GLB_MARQ, GLB_LCD, GLB_COIN, GLB_REJECT, GLB_WIN, GLB_SPK,
  SEL, SEL_SLOTS,
} from './selectorLayout';

const TIER = pickTier();

export type JukeboxSceneProps = JukeboxCabinetProps & {
  /** catalogue drawer is open — the camera shifts so the cabinet stays centred in the free area */
  catalogueOpen?: boolean;
  /** mutable 0..1 audio level from ?jbaudio=1 — read per frame, never re-renders */
  beatRef?: RefObject<number>;
};

/** Missing/corrupt GLB (or a decoder failure) → the procedural cabinet renders instead. */
class GlbBoundary extends Component<{
  fallback: ReactNode; onError: () => void; children: ReactNode;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) {
    console.warn('[jukebox] GLB failed, using procedural cabinet:', err);
    this.props.onError();
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** ?jbdebug=1 — wireframe boxes at each overlay zone + axis gizmo,
 *  so a single screenshot reveals how far the anchors are off. */
const DEBUG = new URLSearchParams(location.search).has('jbdebug');
function DebugZones({ sel }: { sel: { cx: number; cy: number; z: number; width: number; height: number } }) {
  const Box = ({ r, color }: { r: { cx: number; cy: number; z: number; width: number; height: number }; color: string }) => (
    <mesh position={[r.cx, r.cy, r.z]}>
      <boxGeometry args={[r.width, r.height, 0.02]} />
      <meshBasicMaterial color={color} wireframe transparent opacity={0.9} depthTest={false} />
    </mesh>
  );
  return (
    <>
      <Box r={sel} color="#ff0044" />
      <Box r={GLB_DISP} color="#44ff44" />
      <Box r={GLB_WIN} color="#4488ff" />
      <Box r={GLB_SPK} color="#ffee00" />
    </>
  );
}

/** Invisible hover hitbox for a camera zone. */
function ZonePad({ cx, cy, z, w, h, onEnter, onLeave }: {
  cx: number; cy: number; z: number; w: number; h: number;
  onEnter: () => void; onLeave: () => void;
}) {
  return (
    <mesh position={[cx, cy, z + 0.06]} onPointerOver={e => { e.stopPropagation(); onEnter(); }} onPointerOut={onLeave}>
      <planeGeometry args={[w, h]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

/** ?jbpart=interior|tonearm|record — isolation viewer: renders just that
 *  GLB part (normalised, centred at y≈2) so orientation can be checked. */
const PART = new URLSearchParams(location.search).get('jbpart');
const PART_URLS: Record<string, string> = {
  interior: '/jukebox/jukebox-interior.glb',
  tonearm: '/jukebox/tonearm.glb',
  record: '/jukebox/record.glb',
};
function PartView({ url }: { url: string }) {
  const { obj } = usePart(url, { mode: 'center', scale: 2.5 });
  return <primitive object={obj} position={[0, 2.2, 0]} />;
}

/** ?jbdebug — expose the three scene for live measurement probes. */
function SceneProbe() {
  const scene = useThree(s => s.scene);
  if (new URLSearchParams(location.search).has('jbdebug')) {
    (window as unknown as Record<string, unknown>).__jbscene = scene;
  }
  return null;
}

/** ?jbdebug — expose the live overlay rects for bounds-check probes. */
function RectsProbe() {
  (window as unknown as Record<string, unknown>).__jbrects = {
    sel: GLB_SEL, disp: GLB_DISP, marq: GLB_MARQ, lcd: GLB_LCD,
    coin: GLB_COIN, reject: GLB_REJECT, win: GLB_WIN, spk: GLB_SPK,
  };
  return null;
}

/** frameloop="demand" pump: keeps frames flowing while the record spins, and
 *  for ~3s after any state change so damped lifts/swings settle. Idle → zero
 *  GPU churn (glitter/chase freeze, which reads as "powered down" anyway). */
function DemandDriver({ active }: { active: boolean }) {
  const dirtyUntil = useRef(0);
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => { dirtyUntil.current = performance.now() + 3000; });
  useFrame(() => {
    if (active || performance.now() < dirtyUntil.current) invalidate();
  });
  return null;
}

/** Soft warm glow inside the window — idles low, pulses with ?jbaudio=1. */
function BeatLight({ beatRef, playing }: { beatRef?: RefObject<number>; playing: boolean }) {
  const ref = useRef<THREE.PointLight>(null);
  useFrame(() => {
    const l = ref.current;
    if (!l) return;
    const beat = beatRef?.current ?? 0;
    const target = 0.35 + beat * (playing ? 1.6 : 0.5);
    l.intensity += (target - l.intensity) * 0.2;
  });
  return <pointLight ref={ref} position={[0, 3.9, 1.3]} distance={3.2} color="#ffc27d" intensity={0.35} />;
}

/** Everything inside the Canvas — owns the camera rig + zone intents. */
function SceneParts(p: JukeboxSceneProps & {
  glb: boolean;
  zone: ZoneName;
  hoverSong: Song | null;
  controls: React.RefObject<CameraControls | null>;
  setZone: (z: ZoneName) => void;
  setHoverSong: (s: Song | null) => void;
  setGlb: (v: boolean) => void;
}) {
  const cam = useJukeboxCamera({
    controls: p.controls, glb: p.glb, current: p.current, playing: p.playing,
    catalogueOpen: p.catalogueOpen,
    onZone: p.setZone,
  });
  // re-render overlays when measured/anchor rects land (applyGlbRects)
  useSyncExternalStore(subscribeGlbRects, glbRectsVersion);
  const sel = p.glb ? GLB_SEL : SEL;
  return (
    <>
      <CameraControls
        ref={p.controls}
        makeDefault
        smoothTime={0.55}
        onStart={() => cam.poke()}
        onChange={() => cam.poke()}
      />
      <SceneProbe />
      <DemandDriver active={p.playing || !!p.hoverSong || p.coinAir} />
      <BeatLight beatRef={p.beatRef} playing={p.playing} />
      <ambientLight intensity={0.35} />
      <directionalLight position={[5, 7, 6]} intensity={1.6} color="#fff2dd" />
      <directionalLight position={[-6, 5, -4]} intensity={0.7} color="#cfe0ff" />
      <directionalLight position={[0, 3, 7]} intensity={0.35} color="#ffe8c8" />
      <Environment resolution={256}>
        <Lightformer intensity={3} position={[0, 6, -8]} scale={[12, 8, 1]} color="#fff4e0" />
        <Lightformer intensity={1.4} position={[-7, 3, 4]} rotation-y={Math.PI / 3} scale={[4, 8, 1]} color="#ffd9b0" />
        <Lightformer intensity={0.9} position={[7, 4, 3]} rotation-y={-Math.PI / 3} scale={[3, 7, 1]} color="#d5e4ff" />
        <Lightformer intensity={0.5} position={[0, -2, 6]} scale={[10, 4, 1]} color="#e8d8c0" />
      </Environment>

      <GlbBoundary onError={() => p.setGlb(false)} fallback={<Cabinet {...p} beat={0} beatRef={p.beatRef} />}>
        <Suspense fallback={null}>
          {PART && PART_URLS[PART]
            ? <PartView url={PART_URLS[PART]} />
            : <GlbCabinet current={p.current} playing={p.playing}>
                <Mechanism current={p.current} playing={p.playing} />
              </GlbCabinet>}
        </Suspense>
      </GlbBoundary>

      <Selector
        rowSongs={p.rowSongs} current={p.current}
        page={p.page} pages={p.pages} glb={p.glb}
        zoomed={p.zone === 'selector'}
        onPick={s => { cam.poke(); p.onPick(s); }}
        onHover={s => { p.setHoverSong(s); cam.intent(s ? 'selector' : null); }}
        onPage={d => { cam.poke(); p.onPage(d); }}
        onZoneEnter={() => cam.intent('selector')}
        onZoneLeave={() => cam.intent(null)}
      />
      <Displays
        counter={p.counter} hoverSong={p.hoverSong} current={p.current}
        playing={p.playing} coinAir={p.coinAir} glb={p.glb}
        onCoin={() => { cam.poke(); p.onCoin(); }}
        onReject={() => { cam.poke(); p.onReject(); }}
      />

      {/* hover pads for the window / speaker / display zones */}
      <ZonePad cx={sel.cx} cy={sel.cy} z={sel.z} w={sel.width} h={sel.height}
        onEnter={() => cam.intent('selector')} onLeave={() => cam.intent(null)} />
      <ZonePad cx={GLB_DISP.cx} cy={GLB_DISP.cy} z={GLB_DISP.z} w={GLB_DISP.width} h={GLB_DISP.height}
        onEnter={() => cam.intent('display')} onLeave={() => cam.intent(null)} />
      <ZonePad cx={GLB_WIN.cx} cy={GLB_WIN.cy} z={GLB_WIN.z} w={GLB_WIN.width} h={GLB_WIN.height}
        onEnter={() => cam.intent('window')} onLeave={() => cam.intent(null)} />
      <ZonePad cx={GLB_SPK.cx} cy={GLB_SPK.cy} z={GLB_SPK.z} w={GLB_SPK.width} h={GLB_SPK.height}
        onEnter={() => cam.intent('speaker')} onLeave={() => cam.intent(null)} />

      {DEBUG && <><DebugZones sel={sel} /><axesHelper args={[2]} position={[0, 0.001, 0]} /><RectsProbe /></>}
      <ContactShadows position={[0, -0.005, 0]} opacity={0.42} scale={10} blur={2.6} far={5} resolution={512} color="#3a2010" />
      <mesh position={[0, -0.012, 0]} rotation-x={-Math.PI / 2}>
        <circleGeometry args={[9, 48]} />
        <meshStandardMaterial color="#ece4d4" roughness={0.55} metalness={0.05} />
      </mesh>
      {specFor(TIER).bloom && (
        <EffectComposer>
          <Bloom
            intensity={specFor(TIER).bloomIntensity}
            luminanceThreshold={0.72}
            luminanceSmoothing={0.2}
            mipmapBlur
          />
        </EffectComposer>
      )}
    </>
  );
}

export default function JukeboxScene(p: JukeboxSceneProps) {
  const [glb, setGlb] = useState(true);
  const [zone, setZone] = useState<ZoneName>('full');
  const [hoverSong, setHoverSong] = useState<Song | null>(null);
  const controls = useRef<CameraControls | null>(null);

  return (
    <>
      <StageCanvas
        tier={TIER}
        frameloop="demand"
        camera={{ position: [1.9, 2.3, 14.2], fov: 32 }}
        gl={{ preserveDrawingBuffer: DEBUG || !!PART }}
      >
        <SceneParts
          {...p} glb={glb} zone={zone} hoverSong={hoverSong}
          controls={controls} setZone={setZone} setHoverSong={setHoverSong} setGlb={setGlb}
        />
      </StageCanvas>
      {/* accessibility mirror: real buttons for screen readers */}
      <ul className="j3d-a11y" aria-label="Selector strips">
        {p.rowSongs.map((s, i) => s && (
          <li key={s.id}>
            <button type="button" onClick={() => p.onPick(s)} onFocus={() => setZone('selector')}>
              {p.page * SEL_SLOTS + i + 1}. {s.title} by {s.artist}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
