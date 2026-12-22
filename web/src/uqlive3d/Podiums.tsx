/**
 * Podiums — one lectern per uq.contestants entry (join order = seat order).
 * podium.glb is the shell; the LED front panel, portrait screen, rank badge
 * and "NEXT x2" pill are dynamic overlays proud of the baked faces.
 *
 *  - plinth height = plinthHeight(rank, count) — rank never swaps seats
 *  - per-podium spot cone + floor ring in c.color
 *  - states: spinner rises 0.1 + brighter spot + "ON THE WHEEL";
 *    pendingPick chooser pulses "CHOOSING..."; quickfire buzzer flashes
 *    "BUZZED!"; floating ±N on lastDelta; non-participants dim in challenges
 *  - reduced motion: no shake/float-ups, instant plinth changes
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { normalizedClone } from './models';
import { plinthHeight, seatPose, sortedContestants } from '../uqLiveLogic';
import { prefersReducedMotion } from '../three/animation';
import { useLoopingVideo } from '../three/useLoopingVideo';
import type { UqLiveContestant, UqLiveState } from '../api';

useGLTF.preload('/uqlive/podium.glb', true, true);

const PODIUM_SCALE = 1.55;          // scan is ~0.74 → ~1.15 units tall
const REDUCED = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- LED front panel texture ---------- */

const panelCache = new Map<string, THREE.CanvasTexture>();
function ledPanelTexture(c: UqLiveContestant, tag: string | null): THREE.CanvasTexture {
  const key = `${c.name}|${c.points}|${c.color}|${tag}`;
  const hit = panelCache.get(key);
  if (hit) return hit;
  const W = 512, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#05060a'; g.fillRect(0, 0, W, H);
  g.strokeStyle = c.color; g.lineWidth = 6; g.strokeRect(6, 6, W - 12, H - 12);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const name = (tag ?? c.name.toUpperCase()).slice(0, 14);
  let fs = 64;
  g.font = `900 ${fs}px sans-serif`;
  while (g.measureText(name).width > W - 50 && fs > 30) { fs -= 4; g.font = `900 ${fs}px sans-serif`; }
  g.fillStyle = tag ? '#fde047' : '#fff';
  g.fillText(name, W / 2, H * 0.34);
  if (!tag) {
    g.font = '800 58px sans-serif';
    g.fillStyle = c.color;
    g.fillText(c.points.toLocaleString(), W / 2 - 26, H * 0.74);
    g.font = '700 26px sans-serif'; g.fillStyle = 'rgba(255,255,255,0.6)';
    g.textAlign = 'left'; g.fillText('PTS', W / 2 + 26, H * 0.78);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 8; tex.colorSpace = THREE.SRGBColorSpace;
  panelCache.set(key, tex);
  return tex;
}

/* ---------- portrait card: character video → image → emoji poster ---------- */

/** Same-name .webm next to an mp4 = transparent cutout (Presentation B). */
function useAlphaVariant(videoUrl: string | null): string | null {
  const [alpha, setAlpha] = useState<string | null>(null);
  useEffect(() => {
    setAlpha(null);
    if (!videoUrl || !/\.mp4$/i.test(videoUrl)) return;
    const candidate = videoUrl.replace(/\.mp4$/i, '.webm');
    let alive = true;
    void fetch(candidate, { method: 'HEAD' })
      .then(r => { if (alive && r.ok) setAlpha(candidate); })
      .catch(() => {});
    return () => { alive = false; };
  }, [videoUrl]);
  return alpha;
}

function portraitPoster(c: UqLiveContestant): { cv: HTMLCanvasElement; tex: THREE.CanvasTexture } {
  const W = 384, H = 432;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = c.color; g.globalAlpha = 0.35; g.fillRect(0, 0, W, H);
  g.globalAlpha = 1;
  g.font = '200px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(c.avatar ?? '🙂', W / 2, H / 2 - 10);
  g.font = '800 44px sans-serif'; g.fillStyle = '#fff';
  g.fillText(c.name.toUpperCase().slice(0, 14), W / 2, H - 46);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return { cv, tex };
}

const _v = new THREE.Vector3();

/** VideoTexture billboarded to the camera — transparent-WebM cutout mode. */
function AlphaStandee({ src, c }: { src: string; c: UqLiveContestant }) {
  const { texture, ready } = useLoopingVideo(src, true);
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ camera }) => {
    const m = ref.current;
    if (!m) return;
    m.lookAt(camera.position.x, m.getWorldPosition(_v).y, camera.position.z);
  });
  if (!ready || !texture) return null;
  return (
    <mesh ref={ref} position={[0, 1.05, 0.3]}>
      <planeGeometry args={[0.8, 0.9]} />
      <meshBasicMaterial map={texture} transparent alphaTest={0.08} side={THREE.DoubleSide}
        toneMapped={false} />
    </mesh>
  );
}

function Portrait({ c, allowVideo }: { c: UqLiveContestant; allowVideo: boolean }) {
  const url = c.avatarUrl ?? null;
  const isVideo = allowVideo && !!url && /\.(mp4|webm|mov)$/i.test(url);
  const isImage = !!url && !/\.(mp4|webm|mov)$/i.test(url);
  const poster = useMemo(() => portraitPoster(c), [c]);
  const vid = useLoopingVideo(isVideo ? url : null, true);
  const alphaSrc = useAlphaVariant(isVideo ? url : null);

  // image avatarUrl → draw over the colour wash once loaded
  useEffect(() => {
    if (!isImage || !url) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const g = poster.cv.getContext('2d')!;
      const W = poster.cv.width, H = poster.cv.height;
      g.globalAlpha = 0.25; g.fillStyle = c.color; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
      const s = Math.max(W / img.width, (H - 60) / img.height);
      g.drawImage(img, (W - img.width * s) / 2, ((H - 60) - img.height * s) / 2, img.width * s, img.height * s);
      g.font = '800 44px sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'center';
      g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 6;
      const label = c.name.toUpperCase().slice(0, 14);
      g.strokeText(label, W / 2, H - 46); g.fillText(label, W / 2, H - 46);
      poster.tex.needsUpdate = true;
    };
    img.src = url;
  }, [isImage, url, poster, c.color, c.name]);

  const tex = isVideo && vid.ready ? vid.texture : poster.tex;
  return (
    <>
      <mesh position={[0, 1.5, 0.1]}>
        <planeGeometry args={[0.78, 0.88]} />
        <meshStandardMaterial map={tex} emissiveMap={tex} emissive="#ffffff" emissiveIntensity={isVideo && vid.ready ? 0.9 : 0.55} />
      </mesh>
      {alphaSrc && <AlphaStandee src={alphaSrc} c={c} />}
    </>
  );
}

/* ---------- one podium ---------- */

function Podium({ c, rank, uq, seatX, seatZ, yaw, allowVideo, spotMode }: {
  c: UqLiveContestant; rank: number; uq: UqLiveState;
  seatX: number; seatZ: number; yaw: number;
  allowVideo: boolean; spotMode: 'all' | 'hot' | 'none';
}) {
  const gltf = useGLTF('/uqlive/podium.glb', true, true);
  // the scan's LED front faces −z → yaw π to face the audience (+z)
  const shell = useMemo(() => normalizedClone(gltf.scene, { yaw: Math.PI }), [gltf.scene]);
  const root = useRef<THREE.Group>(null);
  const elevator = useRef<THREE.Group>(null);
  const plinth = useRef<THREE.Mesh>(null);
  const spot = useRef<THREE.SpotLight>(null);
  const deltaRef = useRef<THREE.Group>(null);
  const deltaShown = useRef(0);
  const reduced = useRef(prefersReducedMotion() || REDUCED);

  const isSpinner = uq.wheel.spinnerId === c.playerId;
  const isChooser = uq.pendingPick?.chooserId === c.playerId;
  const isBuzzer = uq.quickfire?.buzzerId === c.playerId;
  const isChampion = uq.championId === c.playerId;
  const hasSpot = spotMode === 'all' || (spotMode === 'hot' && (isSpinner || isBuzzer || isChampion));
  const hasChampion = !!uq.championId;
  const inChallenge = uq.challenge?.contestants.includes(c.playerId) ?? true;
  const dim = (!!uq.challenge && !inChallenge) || (hasChampion && !isChampion);
  const h = isChampion ? 0.9 : hasChampion ? 0.06 : plinthHeight(rank, uq.contestants.length);
  const tag = isChampion ? 'CHAMPION!' : isSpinner ? 'ON THE WHEEL' : isChooser ? 'CHOOSING…' : isBuzzer ? 'BUZZED!' : null;
  const panel = ledPanelTexture(c, tag);

  const plinthH = useRef(h);
  const pos = useRef(new THREE.Vector3(seatX, 0, seatZ));
  const spotTarget = useMemo(() => new THREE.Object3D(), []);
  // champion: glide to front-centre under a single beam
  const targetX = isChampion ? 0 : seatX;
  const targetZ = isChampion ? 3.2 : hasChampion ? seatZ - 1.4 : seatZ;
  const targetYaw = isChampion ? 0 : yaw;

  const outer = useRef<THREE.Group>(null);
  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    const lift = isSpinner ? 0.1 : isChampion ? 0.15 : 0;
    const o = outer.current;
    if (o) {
      if (reduced.current) {
        o.position.set(targetX, 0, targetZ); o.rotation.y = targetYaw;
      } else {
        pos.current.x = THREE.MathUtils.damp(pos.current.x, targetX, 2.5, dt);
        pos.current.z = THREE.MathUtils.damp(pos.current.z, targetZ, 2.5, dt);
        o.position.set(pos.current.x, 0, pos.current.z);
        o.rotation.y = THREE.MathUtils.damp(o.rotation.y, targetYaw, 2.5, dt);
      }
    }
    if (reduced.current) {
      plinthH.current = h;
      if (root.current) root.current.position.y = lift;
    } else {
      plinthH.current = THREE.MathUtils.damp(plinthH.current, h, 4, dt);
      const r = root.current;
      if (r) {
        r.position.y = THREE.MathUtils.damp(r.position.y, lift, 4, dt);
        if (isChooser) r.position.y += Math.sin(t * 6) * 0.02;
        r.position.x = isBuzzer ? Math.sin(t * 30) * 0.015 : 0;
      }
    }
    const p = plinth.current;
    if (p) { p.scale.y = Math.max(0.05, plinthH.current); p.position.y = p.scale.y / 2; }
    if (elevator.current) elevator.current.position.y = Math.max(0.05, plinthH.current);
    if (spot.current) spot.current.intensity = isChampion ? 80 : isSpinner ? 60 : isBuzzer ? 45 : 22;
    // floating ±N on points delta
    const d = deltaRef.current;
    if (d) {
      const age = t - deltaShown.current;
      d.visible = age < 2 && c.lastDelta !== 0 && !reduced.current;
      if (d.visible) d.position.y = 1.9 + age * 0.5;
    }
  });

  const top = plinthH.current;
  return (
    <group ref={outer} position={[seatX, 0, seatZ]} rotation-y={yaw}>
      {/* plinth — height ranks the leaderboard (unit box, scaled to h) */}
      <mesh ref={plinth} position={[0, top / 2, 0]}>
        <boxGeometry args={[1.14, 1, 0.74]} />
        <meshStandardMaterial color={isChampion ? '#5b4a12' : '#241a3f'} metalness={0.7} roughness={0.3}
          emissive={isChampion ? '#fde047' : c.color} emissiveIntensity={isChampion ? 0.45 : 0.12} />
      </mesh>
      <group ref={elevator} position-y={h}>
        <group ref={root}>
          <primitive object={shell} scale={PODIUM_SCALE} />
          {/* LED front panel — sits on the baked sloped face */}
          <mesh position={[0, 0.58, 0.575]} rotation-x={-0.12}>
            <planeGeometry args={[0.86, 0.42]} />
            <meshStandardMaterial map={panel} emissiveMap={panel}
              emissive="#ffffff" emissiveIntensity={0.75} />
          </mesh>
          <Portrait c={c} allowVideo={allowVideo} />
          {/* rank badge disc */}
          <mesh position={[-0.42, 1.78, 0.14]} rotation-x={-0.25}>
            <circleGeometry args={[0.13, 24]} />
            <meshStandardMaterial color={rank === 0 ? '#fde047' : rank === 1 ? '#cbd5e1' : rank === 2 ? '#d08a4e' : '#3f3a55'} />
          </mesh>
          <Text position={[-0.42, 1.78, 0.16]} rotation-x={-0.25} fontSize={0.14} color="#1b1230" fontWeight={900} anchorX="center" anchorY="middle">
            {`#${rank + 1}`}
          </Text>
          {c.doubled && (
            <group position={[0.34, 1.78, 0.12]}>
              <mesh position-z={-0.01}>
                <planeGeometry args={[0.46, 0.22]} />
                <meshStandardMaterial color="#fde047" />
              </mesh>
              <Text fontSize={0.12} color="#1b1230" fontWeight={900} anchorX="center" anchorY="middle">
                {'NEXT x2'}
              </Text>
            </group>
          )}
          {/* floating points delta */}
          <group ref={deltaRef} visible={false} position={[0, 1.9, 0.1]}>
            <Text fontSize={0.3} fontWeight={900} anchorX="center" anchorY="middle"
              color={c.lastDelta >= 0 ? '#fde047' : '#f87171'}
              outlineWidth={0.015} outlineColor="#1b1230">
              {`${c.lastDelta >= 0 ? '+' : ''}${c.lastDelta}`}
            </Text>
          </group>
        </group>
      </group>
      {/* floor ring at stage level */}
      <mesh position={[0, 0.012, 0]} rotation-x={-Math.PI / 2}>
        <ringGeometry args={[0.62, 0.72, 40]} />
        <meshBasicMaterial color={c.color} transparent opacity={dim ? 0.25 : 0.8} />
      </mesh>
      {/* overhead spot in contestant colour — cut on weak-GPU tiers */}
      {hasSpot && <>
        <spotLight ref={spot} position={[0.6, 5.6, 1.6]} angle={0.3} penumbra={0.6}
          intensity={isSpinner ? 60 : 22} distance={9} color={c.color}
          target={spotTarget} />
        <primitive object={spotTarget} position={[0, h, 0]} />
        {/* additive beam cone */}
        <mesh position={[0.3, 2.8, 0.8]} rotation-x={0.28} rotation-z={-0.1}>
          <coneGeometry args={[0.5, 3.2, 20, 1, true]} />
          <meshBasicMaterial color={c.color} transparent opacity={isSpinner ? 0.16 : 0.07}
            blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </>}
    </group>
  );
}

/* ---------- the arc of podiums ---------- */

export default function Podiums({ uq, videoIds, spotMode = 'all' }: {
  uq: UqLiveState;
  /** contestants allowed a decoding video portrait (quality-tier budget) */
  videoIds?: Set<string>;
  spotMode?: 'all' | 'hot' | 'none';
}) {
  const ranked = useMemo(() => sortedContestants(uq), [uq]);
  const rankOf = useMemo(() => new Map(ranked.map((c, i) => [c.playerId, i])), [ranked]);
  const n = uq.contestants.length;

  return (
    <group>
      {uq.contestants.map((c, i) => {
        const seat = seatPose(i, n);
        const rank = rankOf.get(c.playerId) ?? i;
        return <Podium key={c.playerId} c={c} rank={rank} uq={uq}
          seatX={seat.x} seatZ={seat.z} yaw={seat.yaw}
          allowVideo={videoIds ? videoIds.has(c.playerId) : true}
          spotMode={spotMode} />;
      })}
    </group>
  );
}
