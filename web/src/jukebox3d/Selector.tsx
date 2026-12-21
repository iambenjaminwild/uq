/**
 * Selector — the 20-strip selector bank (4 columns x 5 rows around the
 * centre red-button column), the row indicator lamps and the page
 * controls, sitting just proud of the selector panel. Positioned by
 * selectorLayout constants (GLB_SEL on the real model, SEL on the
 * procedural fallback). Keyboard/remote spatial nav lives here:
 * ArrowUp/Down ±1, ArrowLeft/Right ±5 across columns — ArrowRight on the
 * last column flips to the next page, ArrowLeft on the first to the
 * previous — Enter picks. The centre buttons are indicator lamps: they
 * glow on the hovered strip's row and the playing strip's row. The gold
 * focus ring only appears after keyboard use.
 */
import { useEffect, useRef, useState } from 'react';
import Strip, { FitText } from './Strip';
import { SEL, GLB_SEL, SEL_ROWS, SEL_SLOTS, stripPos, glbStripPos, stripNav } from './selectorLayout';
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
  const [hoverRow, setHoverRow] = useState(-1); // row lit by pointer hover
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const rowRef = useRef(p.rowSongs);
  rowRef.current = p.rowSongs;
  const pageRef = useRef({ page: p.page, pages: p.pages });
  pageRef.current = { page: p.page, pages: p.pages };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      const f = focusRef.current;
      if (e.key.startsWith('Arrow')) {
        const nav = stripNav(f, e.key as 'ArrowUp', pageRef.current.page, pageRef.current.pages);
        setFocus(nav.focus);
        if (nav.pageDelta) p.onPage(nav.pageDelta as -1 | 1);
        e.preventDefault();
      }
      else if (e.key === 'Enter' && f >= 0) {
        const s = rowRef.current[f];
        if (s) { p.onPick(s); e.preventDefault(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p.onPick, p.onPage]);

  const songs = Array.from({ length: SEL_SLOTS }, (_, i) => p.rowSongs[i] ?? null);
  const playRow = songs.findIndex(s => s && p.current && s.id === p.current.id) % SEL_ROWS;

  return (
    <group
      position={[L.cx, L.cy, L.z]}
      onPointerOver={p.onZoneEnter} onPointerOut={p.onZoneLeave}
    >
      {songs.map((song, i) => (
        <Strip
          key={i} i={i} num={p.page * SEL_SLOTS + i + 1} song={song}
          selected={!!song && !!p.current && song.id === p.current.id}
          focused={focus === i}
          zoomed={p.zoomed}
          pos={pos(i)} w={L.colW} h={L.rowH}
          onPick={p.onPick}
          onHover={s => { setFocus(-1); setHoverRow(s ? i % SEL_ROWS : -1); p.onHover(s); }}
          onFocusStrip={setFocus}
        />
      ))}

      {/* indicator lamps down the centre column — one per row; lit while
          a strip in that row is hovered or playing */}
      {Array.from({ length: SEL_ROWS }, (_, r) => (
        <group key={r} position={[0, (2 - r) * (L.rowH + L.rowGap), 0]}>
          <mesh rotation-x={Math.PI / 2}>
            <cylinderGeometry args={[0.026, 0.03, 0.02, 16]} />
            <meshStandardMaterial
              color={r === hoverRow || r === playRow ? '#ff4d4d' : '#7a1418'}
              emissive="#ff2d2d" emissiveIntensity={r === hoverRow || r === playRow ? 1.4 : 0}
              roughness={0.3}
            />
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
