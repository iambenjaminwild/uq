/**
 * Selector — the 10-strip selector bank, the red button column and the
 * page controls, sitting just proud of the selector panel. Positioned by
 * selectorLayout constants (GLB_SEL on the real model, SEL on the
 * procedural fallback). Keyboard/remote spatial nav lives here:
 * ArrowUp/Down ±1, ArrowLeft/Right ±5 across banks, Enter picks —
 * the gold focus ring only appears after keyboard use.
 */
import { useEffect, useRef, useState } from 'react';
import Strip, { FitText } from './Strip';
import { SEL, GLB_SEL, stripPos, glbStripPos } from './selectorLayout';
import type { Song } from '../api';

type Props = {
  rowSongs: Song[];
  current: Song | null;
  page: number; pages: number;
  glb: boolean;
  zoomed: boolean;
  onPick: (s: Song) => void;
  onHover: (s: Song | null) => void;
  onPage: (d: -1 | 1) => void;
  onZoneEnter?: () => void;
  onZoneLeave?: () => void;
};

export default function Selector(p: Props) {
  const L = p.glb ? GLB_SEL : SEL;
  const pos = p.glb ? glbStripPos : stripPos;
  const [focus, setFocus] = useState(-1);       // -1 = no keyboard focus ring
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const rowRef = useRef(p.rowSongs);
  rowRef.current = p.rowSongs;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      const f = focusRef.current;
      const move = (d: number) => {
        const n = Math.min(9, Math.max(0, (f < 0 ? (d > 0 ? 0 : 9) : f) + d));
        setFocus(n); e.preventDefault();
      };
      if (e.key === 'ArrowDown') move(1);
      else if (e.key === 'ArrowUp') move(-1);
      else if (e.key === 'ArrowRight') move(5);
      else if (e.key === 'ArrowLeft') move(-5);
      else if (e.key === 'Enter' && f >= 0) {
        const s = rowRef.current[f];
        if (s) { p.onPick(s); e.preventDefault(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.onPick]);

  const songs = Array.from({ length: 10 }, (_, i) => p.rowSongs[i] ?? null);

  return (
    <group
      position={[L.cx, L.cy, L.z]}
      onPointerOver={p.onZoneEnter} onPointerOut={p.onZoneLeave}
    >
      {songs.map((song, i) => (
        <Strip
          key={i} i={i} song={song}
          selected={!!song && !!p.current && song.id === p.current.id}
          focused={focus === i}
          zoomed={p.zoomed}
          pos={pos(i)} w={L.colW} h={L.rowH}
          onPick={p.onPick}
          onHover={s => { setFocus(-1); p.onHover(s); }}
          onFocusStrip={setFocus}
        />
      ))}

      {/* red button column between the banks — picks the strip across */}
      {Array.from({ length: 5 }, (_, r) => (
        <group key={r} position={[0, (2 - r) * (L.rowH + L.rowGap), 0]}>
          <mesh
            rotation-x={Math.PI / 2}
            onClick={e => {
              e.stopPropagation();
              const s = songs[focusRef.current >= 5 ? r + 5 : r];
              if (s) p.onPick(s);
            }}
          >
            <cylinderGeometry args={[0.034, 0.04, 0.024, 16]} />
            <meshPhysicalMaterial color="#c3161c" roughness={0.3} clearcoat={0.8} />
          </mesh>
        </group>
      ))}

      {/* on-selector page controls under the strips */}
      <group position={[0, -L.height / 2 - 0.09, 0]}>
        {([[-1, 'bi-chevron-left'], [1, 'bi-chevron-right']] as const).map(([d]) => (
          <mesh
            key={d}
            position={[d * 0.16, 0, 0]}
            onClick={e => { e.stopPropagation(); p.onPage(d as -1 | 1); }}
          >
            <cylinderGeometry args={[0.055, 0.055, 0.02, 20]} />
            <meshStandardMaterial color="#eef1f4" metalness={1} roughness={0.18} />
          </mesh>
        ))}
        <FitText text={'‹'} size={0.07} maxW={0.05} color="#3a3a3a" bold position={[-0.16, 0.004, 0.012]} />
        <FitText text={'›'} size={0.07} maxW={0.05} color="#3a3a3a" bold position={[0.16, 0.004, 0.012]} />
        <FitText
          text={`PAGE ${p.page + 1} / ${p.pages}`}
          size={0.038} maxW={0.2} color="#7a5a18" bold position={[0, 0.002, 0.012]}
        />
      </group>
    </group>
  );
}
