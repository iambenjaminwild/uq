/**
 * Strip — one selector title strip: a cream paper RoundedBox with troika
 * text (bundled TTF — never a CDN). Two-line paper-tag layout: the strip
 * number sits in a narrow left gutter, the bold title auto-fits down to
 * 62% and tickers on hover when it still overflows, and a smaller muted
 * artist line joins underneath only while the camera is at the selector
 * zone (shrunk to 70%, then ellipsised — Courier is monospace so the
 * budget is exact). Each strip gets a deterministic ±0.4° tilt and a hair
 * of depth jitter so the bank reads as real paper. Selected = gold glow,
 * keyboard focus = gold outline ring behind the strip.
 */
import { useRef, useState } from 'react';
import { RoundedBox, Text, useCursor } from '@react-three/drei';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Song } from '../api';

export const STRIP_FONT = '/jukebox/fonts/CourierPrime.ttf';
const MONO_W = 0.6; // Courier Prime advance, as a fraction of font size

/** Deterministic per-strip jitter: tilt ±0.4°, z ±0.0035. */
function jitter(i: number): { rot: number; z: number } {
  const a = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  const b = Math.sin(i * 269.5 + 183.3) * 28001.8384;
  const f = (x: number) => x - Math.floor(x);
  return { rot: (f(a) * 2 - 1) * THREE.MathUtils.degToRad(0.4), z: (f(b) * 2 - 1) * 0.0035 };
}

/** Truncate to `maxChars` with an ellipsis when needed. */
const ellipsize = (s: string, maxChars: number) =>
  s.length <= maxChars ? s : s.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '…';

/** Troika text that shrinks to fit `maxW` (min 62%), nowrap, never overflows. */
export function FitText({ text, size, maxW, color, position, bold, min = 0.62, onFit }: {
  text: string; size: number; maxW: number; color: string;
  position?: [number, number, number]; bold?: boolean; min?: number;
  onFit?: (scale: number) => void;
}) {
  const [scale, setScale] = useState(1);
  return (
    <Text
      font={STRIP_FONT}
      fontSize={size * scale}
      color={color}
      fontWeight={bold ? 600 : 400}
      position={position}
      anchorX="center"
      anchorY="middle"
      whiteSpace="nowrap"
      maxWidth={maxW / Math.min(1, scale + 0.0001) * 3}
      onSync={obj => {
        const bb = obj.textRenderInfo?.blockBounds;
        if (!bb) return;
        const w = bb[2] - bb[0];
        if (w <= 0) return;
        const s = Math.min(1, (maxW / w) * scale);
        const cl = Math.max(min, s);
        if (Math.abs(cl - scale) > 0.02) setScale(cl);
        onFit?.(cl);
      }}
    >
      {text}
    </Text>
  );
}

type Props = {
  i: number;            // strip slot 0-19
  num: number;          // catalogue number printed in the gutter (1-based)
  song: Song | null;
  selected: boolean;
  focused: boolean;     // keyboard/remote focus ring
  zoomed: boolean;      // camera at the selector zone → show the artist line
  pos: [number, number, number];
  w: number; h: number;
  onPick: (s: Song) => void;
  onHover: (s: Song | null) => void;
  onFocusStrip: (i: number) => void;
};

const GUTTER = 0.04; // number gutter width

export default function Strip(p: Props) {
  const [hover, setHover] = useState(false);
  const ticker = useRef<THREE.Group>(null);
  useCursor(hover && !!p.song);
  const s = p.song;
  const glow = s && p.selected ? 0.55 : s && hover ? 0.3 : 0;
  const num = String(p.num).padStart(2, '0');
  const j = jitter(p.i);
  const titleW = p.w - GUTTER - 0.03;
  // Courier is monospace, so the fit is exact — no async measuring: shrink
  // the title down to the 62% floor, then ellipsize whatever still doesn't
  // fit. Hover swaps in the full title and tickers it.
  const titleSize = p.h * 0.38;
  const fit = s ? Math.min(1, titleW / (s.title.length * titleSize * MONO_W)) : 1;
  const titleScale = Math.max(0.62, fit);
  const titleChars = Math.floor(titleW / (titleSize * 0.62 * MONO_W));
  const restTitle = s ? ellipsize(s.title, titleChars) : '';
  const isLong = !!s && restTitle !== s.title;

  // ticker: long titles ping-pong left↔right while hovered
  useFrame(({ clock }) => {
    if (!ticker.current) return;
    const on = hover && isLong && !!s;
    ticker.current.position.x = on ? -Math.abs(Math.sin(clock.elapsedTime * 0.7)) * titleW * 0.24 : 0;
  });

  const over = (e: ThreeEvent<PointerEvent>) => {
    if (!s) return;
    e.stopPropagation(); setHover(true); p.onHover(s);
  };
  const out = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation(); setHover(false); p.onHover(null);
  };
  const click = (e: ThreeEvent<MouseEvent>) => {
    if (!s) return;
    e.stopPropagation(); p.onPick(s);
  };

  // two lines when zoomed; title alone vertically centred otherwise
  const titleY = p.zoomed ? p.h * 0.19 : 0;
  const artistSize = p.h * 0.24;
  const artist = s && p.zoomed
    ? ellipsize(s.artist, Math.floor(titleW / (artistSize * 0.7 * MONO_W)))
    : null;

  return (
    <group position={[p.pos[0], p.pos[1], p.pos[2] + j.z]} rotation-z={j.rot}>
      {p.focused && (
        <RoundedBox args={[p.w + 0.018, p.h + 0.018, 0.004]} radius={0.006} position-z={-0.004}>
          <meshBasicMaterial color="#ffd95e" toneMapped={false} />
        </RoundedBox>
      )}
      <RoundedBox
        args={[p.w, p.h, 0.012]} radius={0.008}
        scale={hover ? 1.03 : 1}
        userData={{ jbOverlay: 'strip' }}
        onPointerOver={over} onPointerOut={out} onClick={click}
      >
        <meshStandardMaterial
          color={s ? '#f4ead0' : '#cfc3a5'} roughness={0.7}
          emissive="#ffd95e" emissiveIntensity={glow}
        />
      </RoundedBox>
      {s && (
        <group position-z={0.014}>
          <Text font={STRIP_FONT} fontSize={p.h * 0.3} fontWeight={600}
            color="#6d3a20" anchorX="center" anchorY="middle" whiteSpace="nowrap"
            position={[-p.w / 2 + GUTTER / 2 + 0.002, 0, 0]}>
            {num}
          </Text>
          <group ref={ticker}>
            <Text
              font={STRIP_FONT} fontSize={titleSize * titleScale} fontWeight={600}
              color="#3a2410" anchorX="center" anchorY="middle" whiteSpace="nowrap"
              position={[-p.w / 2 + GUTTER + titleW / 2, titleY, 0]}
            >
              {hover && isLong ? s.title : restTitle}
            </Text>
          </group>
          {artist && (
            <Text
              font={STRIP_FONT} fontSize={artistSize * 0.7}
              color="#7a6248" anchorX="center" anchorY="middle" whiteSpace="nowrap"
              position={[-p.w / 2 + GUTTER + titleW / 2, -p.h * 0.22, 0]}
            >
              {artist}
            </Text>
          )}
        </group>
      )}
    </group>
  );
}
