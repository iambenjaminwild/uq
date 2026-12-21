/**
 * Strip — one selector title strip: a cream paper RoundedBox with troika
 * text (bundled TTF — never a CDN). Number + auto-fitting title; the artist
 * rides the yellow display on hover/focus and joins the title inline when
 * the camera is at the selector zone. Selected = gold glow, keyboard focus
 * = gold outline ring behind the strip.
 */
import { useRef, useState } from 'react';
import { RoundedBox, Text, useCursor } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import type * as THREE from 'three';
import type { Song } from '../api';

export const STRIP_FONT = '/jukebox/fonts/Oswald.ttf';

/** Troika text that shrinks to fit `maxW` (min 62%), nowrap, never overflows. */
export function FitText({ text, size, maxW, color, position, bold, min = 0.62 }: {
  text: string; size: number; maxW: number; color: string;
  position?: [number, number, number]; bold?: boolean; min?: number;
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
      }}
    >
      {text}
    </Text>
  );
}

type Props = {
  i: number;            // strip slot 0-9
  song: Song | null;
  selected: boolean;
  focused: boolean;     // keyboard/remote focus ring
  zoomed: boolean;      // camera at the selector zone → show artist inline
  pos: [number, number, number];
  w: number; h: number;
  onPick: (s: Song) => void;
  onHover: (s: Song | null) => void;
  onFocusStrip: (i: number) => void;
};

export default function Strip(p: Props) {
  const [hover, setHover] = useState(false);
  const grp = useRef<THREE.Group>(null);
  useCursor(hover && !!p.song);
  const s = p.song;
  const glow = s && p.selected ? 0.55 : s && hover ? 0.3 : 0;
  const num = String(p.i + 1).padStart(2, '0');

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

  return (
    <group position={p.pos}>
      {p.focused && (
        <RoundedBox args={[p.w + 0.018, p.h + 0.018, 0.004]} radius={0.006} position-z={-0.004}>
          <meshBasicMaterial color="#ffd95e" toneMapped={false} />
        </RoundedBox>
      )}
      <RoundedBox
        args={[p.w, p.h, 0.012]} radius={0.008}
        scale={hover ? 1.03 : 1}
        onPointerOver={over} onPointerOut={out} onClick={click}
      >
        <meshStandardMaterial
          color={s ? '#f4ead0' : '#cfc3a5'} roughness={0.7}
          emissive="#ffd95e" emissiveIntensity={glow}
        />
      </RoundedBox>
      {s && (
        <group position-z={0.008}>
          <FitText text={num} size={p.h * 0.34} maxW={0.09} color="#b08d5f" bold position={[-p.w / 2 + 0.055, 0, 0]} />
          <FitText
            text={p.zoomed ? `${s.title} — ${s.artist}` : s.title}
            size={p.h * 0.42} maxW={p.w - 0.13} color="#3a2410" bold
            position={[-p.w / 2 + 0.11 + (p.w - 0.13) / 2, 0, 0]}
          />
        </group>
      )}
    </group>
  );
}
