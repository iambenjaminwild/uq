/**
 * Displays — the green LCD counter, the yellow marquee and the COIN/REJECT
 * chrome buttons, as 3D overlays just proud of the display bezels.
 * Marquee: centred + static while the text fits; it scrolls (clipRect +
 * animated offset, soft edge fades via a duplicate pass) only on overflow
 * and restarts on each song change. COIN/REJECT are real chrome buttons
 * with a damped press animation.
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBox } from '@react-three/drei';
import { damp } from '../three/animation';
import { FitText, STRIP_FONT } from './Strip';
import { Text } from '@react-three/drei';
import { GLB_DISP } from './selectorLayout';
import type { Song } from '../api';

const MARQ_W = 0.52; // marquee text window width inside the bezel

type Props = {
  counter: number;
  hoverSong: Song | null;
  current: Song | null;
  playing: boolean;
  coinAir: boolean;
  glb: boolean;
  onCoin: () => void;
  onReject: () => void;
};

function ChromeButton({ label, x, w, onPress, air }: {
  label: string; x: number; w: number; onPress: () => void; air?: boolean;
}) {
  const press = useRef(0);
  const grp = useRef<THREE.Group>(null);
  useFrame((_s, dt) => {
    press.current = damp(press.current, 0, 8, dt);
    if (grp.current) grp.current.position.z = -0.01 * Math.min(1, press.current) + (air ? Math.sin(performance.now() / 90) * 0.004 : 0);
  });
  return (
    <group position={[x, 0, 0]}>
      <group ref={grp}>
        <RoundedBox
          args={[w, 0.15, 0.05]} radius={0.02}
          onClick={e => { e.stopPropagation(); press.current = 1; onPress(); }}
        >
          <meshStandardMaterial color="#dfe4ea" metalness={1} roughness={0.22} />
        </RoundedBox>
        <FitText text={label} size={0.055} maxW={w - 0.08} color="#4a4038" bold position={[0, 0.012, 0.028]} />
      </group>
    </group>
  );
}

/** Marquee that scrolls via clipRect + offset when the text overflows. */
function MarqueeText({ text, playing }: { text: string; playing: boolean }) {
  const ref = useRef<THREE.Object3D>(null);
  const wRef = useRef(0);      // measured text width
  const over = useRef(false);
  const off = useRef(0);
  useFrame((_s, dt) => {
    const w = wRef.current;
    if (w <= MARQ_W || !ref.current) { off.current = 0; return; }
    off.current = (off.current + dt * (playing ? 0.16 : 0.10)) % (w + 0.35);
    ref.current.position.x = MARQ_W / 2 - off.current;
  });
  return (
    <group>
      <Text
        ref={ref as never}
        font={STRIP_FONT}
        fontSize={0.085}
        color="#5a3c08"
        fontWeight={600}
        position={[MARQ_W / 2, 0, 0]}
        anchorX="left" anchorY="middle"
        whiteSpace="nowrap"
        clipRect={[0, -0.2, MARQ_W, 0.2]}
        onSync={obj => {
          const bb = obj.textRenderInfo?.blockBounds;
          if (bb) { wRef.current = bb[2] - bb[0]; over.current = wRef.current > MARQ_W; }
        }}
      >
        {text}
      </Text>
    </group>
  );
}

export default function Displays(p: Props) {
  const cy = p.glb ? GLB_DISP.cy : 2.06;
  const cz = p.glb ? GLB_DISP.z : 0.5;
  const lcd = p.counter > 0 ? String(p.counter).padStart(3, '0') : '---';
  const text = p.hoverSong
    ? `${p.hoverSong.artist} — ${p.hoverSong.title}`
    : p.current
      ? `${p.current.artist} — ${p.current.title}`
      : 'SELECT YOUR TUNE';
  return (
    <group position={[0, cy, cz]}>
      {/* LCD */}
      <RoundedBox args={[0.34, 0.16, 0.03]} radius={0.015} position={[-0.42, 0, 0]}>
        <meshStandardMaterial color="#140e08" roughness={0.4} />
      </RoundedBox>
      <FitText text={lcd} size={0.11} maxW={0.26} color="#7dff8f" bold position={[-0.42, 0, 0.02]} />
      {/* marquee */}
      <RoundedBox args={[0.6, 0.16, 0.03]} radius={0.015} position={[0.16, 0, 0]}>
        <meshStandardMaterial
          color="#ffd95e" roughness={0.5} metalness={0.1}
          emissive="#ffbe3c" emissiveIntensity={p.playing ? 0.5 : 0.15}
        />
      </RoundedBox>
      <group position={[-0.11, 0, 0.02]}>
        <MarqueeText key={text} text={text} playing={p.playing} />
      </group>
      {/* COIN / REJECT */}
      <ChromeButton label="COIN" x={0.55} w={0.2} onPress={p.onCoin} air={p.coinAir} />
      <ChromeButton label="REJECT" x={0.78} w={0.24} onPress={p.onReject} />
    </group>
  );
}
