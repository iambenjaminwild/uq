/** The Video page's clip timeline — multi-track lanes over the shared
 *  project timeline (the NLE strip under the viewer, Resolve-Cut-style).
 *
 *  Lanes: markers / V1 video / V2 lyrics overlay / audio stems. Clips are
 *  DOM blocks (drag to move, edge-drag to trim, alt-drag to slip,
 *  double-click or S to split at the pointer/playhead). All edits write
 *  project.timeline.clips — non-destructive; ffmpeg flattens on publish.
 *
 *  Units: clips and the ruler are SECONDS on the song timeline. Media time
 *  inside a clip = clipMediaSec (trim + slip fold in, and the primary video
 *  clip's mapping is exactly Stage's videoT = songT + #VIDEOGAP). */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clipMediaSec, clipVideoGapSec, trackOf,
  type StudioClip, type StudioTimeline, type StudioTrack, type StudioTrackType,
} from './studioTimeline';
import { beatToSec } from './chartUtils';
import type { StudioMarker } from './studioTimeline';

const LANES: { type: StudioTrackType; label: string }[] = [
  { type: 'markers', label: 'Markers' },
  { type: 'video', label: 'V1' },
  { type: 'lyrics', label: 'V2' },
  { type: 'vocalStem', label: 'A1' },
  { type: 'instrumental', label: 'A2' },
  { type: 'original', label: 'A3' },
];
const LANE_H: Partial<Record<StudioTrackType, number>> = {
  markers: 22, video: 56, lyrics: 22, vocalStem: 34, instrumental: 34, original: 34,
};
const EDGE_PX = 7;
const SNAP_PX = 9;

type DragKind = 'move' | 'l' | 'r' | 'slip';
interface DragState {
  clipId: string; kind: DragKind; x0: number;
  orig: StudioClip; moved: boolean; cur: StudioClip;
}

export interface VideoTimelineProps {
  timeline: StudioTimeline;
  /** live marker list — tl.markers only syncs on save, so edits render laggy
   *  without this (canonically `markers` state in StudioPage) */
  markers: StudioMarker[];
  bpm: number; gapMs: number; dur: number;
  playT: number; loopS: { a: number; b: number } | null;
  pxSec: number; scrollS: number;
  /** waveform per audio lane type (bucket-normalised peaks) */
  peaksFor: (type: StudioTrackType) => { mid: Float32Array; dur: number } | null;
  /** filmstrip frame at a MEDIA second, or undefined while decoding */
  filmThumb: (mediaSec: number) => HTMLCanvasElement | undefined;
  queueFilm: (mediaSec: number) => void;
  /** media duration per clip (bounds the right-edge trim) */
  mediaDurFor: (clip: StudioClip) => number;
  selClip: string | null;
  onSelectClip: (id: string | null) => void;
  onSeek: (sec: number) => void;
  onSetLoop: (loop: { a: number; b: number } | null) => void;
  onPatchClip: (id: string, patch: Partial<StudioClip>) => void;
  onSplitClip: (id: string, atSec: number) => void;
  /** markers → video cuts: split every video clip at each section boundary */
  onSplitAtMarkers?: () => void;
  onDeleteClip: (id: string) => void;
  onSetScroll: (sec: number) => void;
  onSetPxSec: (px: number) => void;
  /** lyric overlay regions for the V2 lane (phrase bounds, seconds) */
  lyricRegions: { a: number; b: number }[];
  /** snap targets in seconds: marker/phrase edges + clip edges + playhead */
  snapPoints: number[];
  /** beat-grid snap interval in seconds, or null to disable grid snapping */
  snapGridS: number | null;
}

const fmtT = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`;

export function StudioVideoTimeline(p: VideoTimelineProps) {
  const { timeline, pxSec, scrollS, dur } = p;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragClip, setDragClip] = useState<StudioClip | null>(null);
  const [snapAt, setSnapAt] = useState<number | null>(null);
  const [hint, setHint] = useState('');
  const [viewportW, setViewportW] = useState(800);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportW(Math.max(1, el.clientWidth));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(entries => {
      const cw = entries[0]?.contentRect.width ?? el.clientWidth;
      setViewportW(Math.max(1, cw));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const w = Math.max(1, viewportW);
  const xOf = (s: number) => (s - scrollS) * pxSec;
  const secAtX = (x: number) => scrollS + x / pxSec;
  const shown = (c: StudioClip) => (dragClip && dragClip.id === c.id ? dragClip : c);

  const selectedClip = useMemo(
    () => (p.selClip ? timeline.clips.find(c => c.id === p.selClip) ?? null : null),
    [p.selClip, timeline.clips],
  );
  const selectedTrack = useMemo(
    () => (selectedClip ? timeline.tracks.find(t => t.id === selectedClip.trackId) ?? null : null),
    [selectedClip, timeline.tracks],
  );
  const canEditSelected = Boolean(selectedClip && !selectedTrack?.lock);

  const splitSelected = () => {
    if (!selectedClip || !canEditSelected) return;
    const clipEnd = selectedClip.start + (selectedClip.out - selectedClip.in);
    const at = p.playT > selectedClip.start + 0.05 && p.playT < clipEnd - 0.05
      ? p.playT
      : (selectedClip.start + clipEnd) / 2;
    p.onSplitClip(selectedClip.id, at);
  };

  const fitSong = () => {
    if (dur <= 0) return;
    p.onSetPxSec(Math.max(8, Math.min(600, w / Math.max(1, dur))));
    p.onSetScroll(0);
  };

  /** Snap a timeline second to points + grid within SNAP_PX. */
  const snapSec = (s: number): { value: number; snapped: boolean } => {
    let best = s, bestD = SNAP_PX / pxSec, snapped = false;
    for (const pt of p.snapPoints) {
      const d = Math.abs(s - pt);
      if (d < bestD) { bestD = d; best = pt; snapped = true; }
    }
    if (p.snapGridS) {
      const g = Math.round(s / p.snapGridS) * p.snapGridS;
      if (Math.abs(s - g) < bestD) { best = g; snapped = true; }
    }
    return { value: best, snapped };
  };

  const onClipDown = (e: React.PointerEvent, clip: StudioClip, kind: DragKind) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    p.onSelectClip(clip.id);
    dragRef.current = { clipId: clip.id, kind, x0: e.clientX, orig: clip, moved: false, cur: clip };
    setDragClip(clip);
    const move = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const ds = (ev.clientX - d.x0) / pxSec;
      if (Math.abs(ds) > 0.005) d.moved = true;
      const o = d.orig;
      let n: StudioClip = o;
      let nextSnap: number | null = null;
      if (d.kind === 'move') {
        const res = snapSec(o.start + ds);
        if (res.snapped) nextSnap = Math.max(0, res.value);
        n = { ...o, start: Math.max(0, res.value) };
      } else if (d.kind === 'l') {
        const res = snapSec(o.start + ds);
        if (res.snapped) nextSnap = Math.max(0, res.value);
        const dIn = Math.max(-o.start, Math.min(o.out - o.in - 0.02, res.value - o.start));
        n = { ...o, start: o.start + dIn, in: o.in + dIn };
      } else if (d.kind === 'r') {
        const end = o.start + (o.out - o.in);
        const res = snapSec(end + ds);
        if (res.snapped) nextSnap = Math.max(0, res.value);
        const maxOut = p.mediaDurFor(o) || Infinity;
        n = { ...o, out: Math.min(maxOut, Math.max(o.in + 0.02, o.in + (res.value - o.start))) };
      } else {
        // slip — media follows the pointer inside fixed clip bounds
        n = { ...o, offset: o.offset - ds };
      }
      d.cur = n;
      setDragClip(n);
      setSnapAt(nextSnap);
      const gap = clipVideoGapSec(n);
      setHint(`${d.kind === 'slip' ? 'slip' : d.kind === 'move' ? 'start' : d.kind} ${fmtT(Math.max(0, n.start))} · gap ${gap >= 0 ? '+' : ''}${gap.toFixed(2)}s`);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const d = dragRef.current;
      dragRef.current = null;
      setDragClip(null);
      setSnapAt(null);
      if (d?.moved) {
        const { id: _drop1, trackId: _drop2, mediaId: _drop3, ...patch } = d.cur;
        p.onPatchClip(d.clipId, patch);
      }
      setHint('');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const rulerTicks = useMemo(() => {
    const span = w / pxSec;
    const step = span > 120 ? 10 : span > 40 ? 5 : span > 12 ? 1 : span > 4 ? 0.5 : 0.1;
    const ticks: number[] = [];
    for (let s = Math.floor(scrollS / step) * step; s <= scrollS + span + step; s += step)
      if (s >= 0) ticks.push(Number(s.toFixed(3)));
    return { ticks, step };
  }, [scrollS, pxSec, w]);

  const wheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const f = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      const anchor = secAtX(e.clientX - (scrollRef.current?.getBoundingClientRect().left ?? 0));
      const next = Math.max(8, Math.min(600, pxSec * f));
      p.onSetPxSec(next);
      p.onSetScroll(Math.max(0, anchor - (anchor - scrollS) * (pxSec / next)));
    } else {
      p.onSetScroll(Math.max(0, Math.min(Math.max(0, dur - w / pxSec), scrollS + (e.deltaY + e.deltaX) / pxSec)));
    }
  };

  const laneHeight = (t: StudioTrack) => t.height || LANE_H[t.type] || 30;
  const clipsFor = (type: StudioTrackType) =>
    timeline.clips.filter(c => trackOf(timeline, type)?.id === c.trackId);

  const renderClipBody = (c: StudioClip, type: StudioTrackType) => {
    const cw = (c.out - c.in) * pxSec;
    if (type === 'video') {
      if (c.mediaId.startsWith('fallback:')) {
        return <span className="vtl-clip-label"><i className="bi bi-image" /> {c.mediaId === 'fallback:cover' ? 'Cover fallback' : 'Background'}</span>;
      }
      const slot = Math.max(0.5, Math.ceil((56 / pxSec) * 2) / 2);
      const frames: React.ReactNode[] = [];
      for (let s = 0; s * pxSec < cw; s += slot) {
        const msec = Math.max(0, clipMediaSec(c, c.start + s));
        const th = p.filmThumb(msec);
        if (!th) p.queueFilm(msec);
        frames.push(th
          ? <canvas key={s} ref={el => { if (el) { el.width = th.width; el.height = th.height; el.getContext('2d')?.drawImage(th, 0, 0); } }}
              style={{ width: slot * pxSec, height: '100%', objectFit: 'cover' }} />
          : <span key={s} className="vtl-thumb-gap" style={{ width: slot * pxSec }} />);
        if (frames.length > 400) break;
      }
      return <div className="vtl-film">{frames}</div>;
    }
    if (type === 'vocalStem' || type === 'instrumental' || type === 'original') {
      return <WaveClip peaks={p.peaksFor(type)} inS={c.in + c.offset} outS={c.out + c.offset} width={cw} />;
    }
    return <span className="vtl-clip-label">{c.mediaId}</span>;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
    if (e.key === 's' || e.key === 'S') {
      if (canEditSelected) { e.preventDefault(); splitSelected(); }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedClip && canEditSelected) {
      e.preventDefault();
      p.onDeleteClip(selectedClip.id);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? 1 : 0.1;
      const next = Math.max(0, Math.min(Math.max(0, dur), p.playT + (e.key === 'ArrowRight' ? step : -step)));
      p.onSeek(next);
    } else if (e.key === 'Escape' && p.selClip) {
      e.preventDefault();
      p.onSelectClip(null);
    }
  };

  return (
    <div className="vtl-wrap" role="region" aria-label="Clip timeline" tabIndex={0} onKeyDown={onKeyDown}>
      <div className="vtl-toolbar" role="toolbar" aria-label="Timeline actions">
        <button type="button" className="vtl-tool-btn" disabled={!canEditSelected} onClick={splitSelected}
          title="Split selected clip at playhead (S)">
          <i className="bi bi-scissors" aria-hidden="true" /> Split
        </button>
        <button type="button" className="vtl-tool-btn danger" disabled={!canEditSelected}
          onClick={() => { if (selectedClip) p.onDeleteClip(selectedClip.id); }}
          title="Delete selected clip (Delete)">
          <i className="bi bi-trash3" aria-hidden="true" /> Delete
        </button>
        <button type="button" className="vtl-tool-btn" onClick={() => p.onSetPxSec(Math.max(8, pxSec / 1.25))}
          aria-label="Zoom out timeline" title="Zoom out">
          <i className="bi bi-zoom-out" aria-hidden="true" />
        </button>
        <button type="button" className="vtl-tool-btn" onClick={() => p.onSetPxSec(Math.min(600, pxSec * 1.25))}
          aria-label="Zoom in timeline" title="Zoom in">
          <i className="bi bi-zoom-in" aria-hidden="true" />
        </button>
        <button type="button" className="vtl-tool-btn" onClick={fitSong} title="Fit whole song in view">
          Fit
        </button>
        <span className="vtl-tool-spacer" />
        <span className="vtl-tool-hint">S split · Del delete · Alt-drag slip · ←/→ step</span>
      </div>
      <div className="vtl">
        <div className="vtl-rail">
          <div className="vtl-rail-row" style={{ height: 22 }}><span className="vtl-rail-name"><i className="bi bi-stopwatch" /></span></div>
          {LANES.map(({ type, label }) => {
            const t = trackOf(timeline, type);
            if (!t) return null;
            return (
              <div key={type} className={`vtl-rail-row${t.mute ? ' off' : ''}`} style={{ height: laneHeight(t) }}>
                <span className="vtl-rail-name" title={t.name}>
                  <em>{label}</em> {t.name}
                </span>
                {type === 'markers' && p.onSplitAtMarkers && p.markers.length > 0 && (
                  <button type="button" className="vtl-rail-btn" title="Split video clips at every marker boundary"
                    onClick={p.onSplitAtMarkers}><i className="bi bi-scissors" /></button>
                )}
              </div>
            );
          })}
        </div>
        <div className="vtl-scroll" ref={scrollRef} onWheel={wheel}>
          <div className="vtl-ruler"
            onPointerDown={e => {
              const r = e.currentTarget.getBoundingClientRect();
              const seekTo = (ev: { clientX: number }) => p.onSeek(Math.max(0, secAtX(ev.clientX - r.left)));
              seekTo(e);
              const mv = (ev: PointerEvent) => seekTo(ev);
              const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
              window.addEventListener('pointermove', mv);
              window.addEventListener('pointerup', up);
            }}>
            {rulerTicks.ticks.map(s => (
              <span key={s} className="vtl-tick" style={{ left: xOf(s) }}>
                {rulerTicks.step >= 1 ? <span className="vtl-tick-label">{fmtT(s)}</span> : null}
              </span>
            ))}
            {p.loopS && (
              <div className="vtl-loop" style={{ left: xOf(p.loopS.a), width: Math.max(2, (p.loopS.b - p.loopS.a) * pxSec) }} />
            )}
            {p.markers.map(m => {
              const a = beatToSec(m.startBeat, p.bpm, p.gapMs);
              const b = beatToSec(m.endBeat, p.bpm, p.gapMs);
              return <div key={m.id} className="vtl-ruler-marker" title={m.label}
                style={{ left: xOf(a), width: Math.max(2, (b - a) * pxSec), background: m.color }} />;
            })}
          </div>
          {LANES.map(({ type }) => {
            const t = trackOf(timeline, type);
            if (!t) return null;
            const h = laneHeight(t);
            const clips = clipsFor(type);
            return (
              <div key={type} className={`vtl-lane${t.mute ? ' off' : ''}`} style={{ height: h }}
                onPointerDown={e => { if (e.target === e.currentTarget) p.onSelectClip(null); }}>
                {type === 'markers' && p.markers.map(m => {
                  const a = beatToSec(m.startBeat, p.bpm, p.gapMs);
                  const b = beatToSec(m.endBeat, p.bpm, p.gapMs);
                  return <span key={m.id} className="vtl-marker" title={m.label}
                    style={{ left: xOf(a), width: Math.max(3, (b - a) * pxSec), borderColor: m.color }}>{m.label}</span>;
                })}
                {type === 'lyrics' && p.lyricRegions.map((r, i) => (
                  <span key={i} className="vtl-lyric-region" style={{ left: xOf(r.a), width: Math.max(3, (r.b - r.a) * pxSec) }} />
                ))}
                {clips.map(c0 => {
                  const c = shown(c0);
                  const cx = xOf(c.start), cw = (c.out - c.in) * pxSec;
                  return (
                    <div key={c.id}
                      className={`vtl-clip${p.selClip === c.id ? ' sel' : ''}${t.lock ? ' locked' : ''}`}
                      style={{ left: cx, width: Math.max(4, cw), borderColor: t.color }}
                      title={`${c.mediaId}\nstart ${fmtT(c.start)} · in ${fmtT(c.in)} · out ${fmtT(c.out)} · gap ${clipVideoGapSec(c).toFixed(2)}s`}
                      onPointerDown={e => {
                        if (t.lock) { p.onSelectClip(c.id); return; }
                        const r = e.currentTarget.getBoundingClientRect();
                        const lx = e.clientX - r.left;
                        const kind: DragKind = e.altKey ? 'slip' : lx < EDGE_PX ? 'l' : lx > r.width - EDGE_PX ? 'r' : 'move';
                        onClipDown(e, c, kind);
                      }}
                      onDoubleClick={e => {
                        if (t.lock) return;
                        const r = e.currentTarget.getBoundingClientRect();
                        p.onSplitClip(c.id, c.start + (e.clientX - r.left) / pxSec);
                      }}>
                      {!t.lock && <span className="vtl-edge l" />}
                      {renderClipBody(c, type)}
                      {!t.lock && <span className="vtl-edge r" />}
                      {type === 'video' && (
                        <span className="vtl-gap-badge">{clipVideoGapSec(c) >= 0 ? '+' : ''}{clipVideoGapSec(c).toFixed(2)}s</span>
                      )}
                    </div>
                  );
                })}
                {p.loopS && (
                  <div className="vtl-loop-lane" style={{ left: xOf(p.loopS.a), width: Math.max(2, (p.loopS.b - p.loopS.a) * pxSec) }} />
                )}
              </div>
            );
          })}
          {snapAt !== null && <div className="vtl-snap-line" style={{ left: xOf(snapAt) }} />}
          <div className="vtl-playhead" style={{ left: xOf(p.playT) }} />
          {hint && <div className="vtl-hint">{hint}</div>}
        </div>
      </div>
    </div>
  );
}

/** Canvas waveform inside an audio clip — buckets are media-time. */
function WaveClip({ peaks, inS, outS, width }: { peaks: { mid: Float32Array; dur: number } | null; inS: number; outS: number; width: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const draw = (el: HTMLCanvasElement | null) => {
    ref.current = el;
    if (!el || width < 2) return;
    const h = el.parentElement?.clientHeight ?? 30;
    el.width = Math.round(width); el.height = h;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    const mid = peaks?.mid;
    const pd = peaks?.dur || outS || 1;
    for (let x = 0; x < width; x++) {
      const msec = inS + (x / width) * (outS - inS);
      const b = Math.min(mid ? mid.length - 1 : 0, Math.max(0, Math.floor(msec / pd * (mid?.length ?? 1))));
      const v = mid ? mid[b] : 0.05;
      const bh = Math.max(1, v * (h - 4));
      ctx.fillRect(x, (h - bh) / 2, 1, bh);
    }
  };
  return <canvas ref={draw} className="vtl-wave" style={{ width }} />;
}
