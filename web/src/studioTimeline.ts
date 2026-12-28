/** Shared project timeline — the single model every Studio page renders a
 *  different lens on (Resolve-style). Lives in the project file, versioned,
 *  migrated on load, round-tripped through .uqsp.
 *
 *  Units: clip times are SECONDS on the song timeline (markers stay in ULT
 *  beats — they belong to the chart). Mix gains are LINEAR (0–1.5) to match
 *  stageTrackMix; EQ bands are dB (−12…+12).
 *
 *  UltraStar mapping (export stays untouched — these helpers translate):
 *    #VIDEOGAP  ↔ primary video clip  (clip.start + clip.offset)
 *    #START     ↔ primary original-audio clip .in
 *    #END       ↔ primary original-audio clip .out (0/absent = file end) */

export const STUDIO_TIMELINE_V = 1;

export type StudioTrackType =
  | 'lyrics' | 'pitch' | 'vocalStem' | 'instrumental' | 'original' | 'video' | 'markers';

export interface StudioTrack {
  id: string;
  type: StudioTrackType;
  name: string;
  color: string;
  mute: boolean;
  solo: boolean;
  lock: boolean;
  /** lane height in px — 0 = default for the page rendering it */
  height: number;
}

export interface StudioClip {
  id: string;
  trackId: string;
  /** media source — song filename ('song.mp4'), or 'chart' for phrase lanes */
  mediaId: string;
  /** position on the song timeline, seconds */
  start: number;
  /** source in/out trim, seconds */
  in: number;
  out: number;
  /** extra media-clock shift, seconds (video audio-vs-picture slip) */
  offset: number;
}

/** Named section region (Verse / Chorus / …) in ULT beat units. */
export interface StudioMarker {
  id: string;
  label: string;
  startBeat: number;
  endBeat: number;
  color: string;
}

export interface StudioMixStrip {
  trackId: string;
  /** linear gain 0–1.5 (1 = unity) */
  gain: number;
  /** −1 … +1 */
  pan: number;
  /** 6-band EQ gains in dB (−12…+12): 60/230/910/3.6k/8k/14k Hz */
  eq: number[];
}

export interface StudioBus {
  id: 'singer' | 'preview' | 'master';
  gain: number;
  /** singer bus only — guide vocal bleed 0–1 (Stage 'guide' mode = 0.15) */
  guideLevel?: number;
  /** master bus only — loudness normalisation target */
  targetLufs?: number;
}

export interface StudioTimeline {
  v: number;
  tracks: StudioTrack[];
  clips: StudioClip[];
  markers: StudioMarker[];
  mix: { strips: StudioMixStrip[]; buses: StudioBus[] };
}

export const TRACK_ORDER: StudioTrackType[] = [
  'markers', 'video', 'lyrics', 'pitch', 'vocalStem', 'instrumental', 'original',
];

const TRACK_DEFS: Record<StudioTrackType, { name: string; color: string }> = {
  markers:      { name: 'Markers',      color: '#fbbf24' },
  video:        { name: 'V1 Video',     color: '#60a5fa' },
  lyrics:       { name: 'Lyrics',       color: '#ec4899' },
  pitch:        { name: 'Pitch',        color: '#38bdf8' },
  vocalStem:    { name: 'Vocal stem',   color: '#a78bfa' },
  instrumental: { name: 'Instrumental', color: '#4ade80' },
  original:     { name: 'A1 Original',  color: '#f59e0b' },
};

const newId = (pfx: string) => `${pfx}-${Math.random().toString(36).slice(2, 9)}`;

const defStrip = (trackId: string): StudioMixStrip => ({ trackId, gain: 1, pan: 0, eq: [0, 0, 0, 0, 0, 0] });
const defBuses = (): StudioBus[] => [
  { id: 'singer', gain: 1, guideLevel: 0.15 },
  { id: 'preview', gain: 1 },
  { id: 'master', gain: 1, targetLufs: -14 },
];

const defTrack = (type: StudioTrackType): StudioTrack => ({
  id: type, type, name: TRACK_DEFS[type].name, color: TRACK_DEFS[type].color,
  mute: false, solo: false, lock: false, height: 0,
});

const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, Number(v))) : fallback;
const numOr = (v: unknown, fallback: number): number => (Number.isFinite(v) ? Number(v) : fallback);

/** What the migration knows about the world outside the project record. */
export interface TimelineSeed {
  /** legacy top-level project markers — folded into timeline.markers */
  markers?: StudioMarker[];
  /** song video filename (mediaId for the primary video clip) */
  video?: string;
  /** #VIDEOGAP, seconds — primary video clip .start */
  videoGapSec?: number;
  /** song audio filename (mediaId for the original clip) */
  audio?: string;
  /** #START/#END song trim, seconds — original clip .in/.out */
  startSec?: number;
  endSec?: number;
  /** media duration for clip .out when no trim is set */
  durSec?: number;
}

/** #VIDEOGAP → clip fields. Positive gap = video media runs AHEAD of the
 *  song clock (Stage: videoT = songT + gap) — a source trim, so it lands on
 *  clip.in. Negative gap = video delayed — lands on clip.start. */
function gapToClip(gap: number): { start: number; in: number } {
  return gap >= 0 ? { start: 0, in: gap } : { start: -gap, in: 0 };
}

/** Fresh timeline: the seven canonical tracks, clips from the seed, empty
 *  markers (or the project's legacy set), unity mix. */
export function defaultTimeline(seed: TimelineSeed = {}): StudioTimeline {
  const tracks = TRACK_ORDER.map(defTrack);
  const clips: StudioClip[] = [];
  if (seed.video) {
    const g = gapToClip(seed.videoGapSec ?? 0);
    clips.push({
      id: 'clip-video-0', trackId: 'video', mediaId: seed.video,
      start: g.start, in: g.in,
      out: Math.max(g.in, seed.durSec ?? 0), offset: 0,
    });
  }
  if (seed.audio) {
    const inS = Math.max(0, seed.startSec ?? 0);
    clips.push({
      id: 'clip-original-0', trackId: 'original', mediaId: seed.audio,
      start: 0, in: inS,
      out: Math.max(inS, seed.endSec ?? seed.durSec ?? 0), offset: 0,
    });
  }
  return {
    v: STUDIO_TIMELINE_V,
    tracks,
    clips,
    markers: (seed.markers ?? []).map(sanitiseMarker),
    mix: { strips: tracks.map(t => defStrip(t.id)), buses: defBuses() },
  };
}

const TRACK_TYPES = new Set<StudioTrackType>(TRACK_ORDER);

function sanitiseTrack(raw: unknown): StudioTrack | null {
  const t = raw as Record<string, unknown> | null;
  if (!t || typeof t !== 'object') return null;
  const type = String(t.type) as StudioTrackType;
  if (!TRACK_TYPES.has(type)) return null;
  const def = TRACK_DEFS[type];
  return {
    id: typeof t.id === 'string' && t.id ? t.id : newId('t'),
    type,
    name: typeof t.name === 'string' && t.name ? t.name.slice(0, 60) : def.name,
    color: typeof t.color === 'string' && t.color ? t.color.slice(0, 24) : def.color,
    mute: !!t.mute, solo: !!t.solo, lock: !!t.lock,
    height: clampNum(t.height, 0, 600, 0),
  };
}

function sanitiseClip(raw: unknown, trackIds: Set<string>): StudioClip | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return null;
  const trackId = String(c.trackId ?? '');
  if (!trackIds.has(trackId)) return null;
  const start = Math.max(0, numOr(c.start, 0));
  const inS = Math.max(0, numOr(c.in, 0));
  const outS = Math.max(inS, numOr(c.out, inS));
  return {
    id: typeof c.id === 'string' && c.id ? c.id : newId('c'),
    trackId,
    mediaId: typeof c.mediaId === 'string' ? c.mediaId.slice(0, 260) : '',
    start, in: inS, out: outS,
    offset: numOr(c.offset, 0),
  };
}

function sanitiseMarker(raw: unknown): StudioMarker {
  const m = raw as Record<string, unknown> | null;
  const startBeat = numOr(m?.startBeat, 0);
  return {
    id: typeof m?.id === 'string' && m.id ? m.id : newId('m'),
    label: String(m?.label ?? 'Section').slice(0, 40),
    startBeat,
    endBeat: Math.max(startBeat, numOr(m?.endBeat, startBeat)),
    color: String(m?.color ?? '#4d8dff').slice(0, 24),
  };
}

function sanitiseStrip(raw: unknown, trackId: string): StudioMixStrip {
  const s = raw as Record<string, unknown> | null;
  const eq = Array.isArray(s?.eq) ? s!.eq.slice(0, 6).map(v => clampNum(v, -12, 12, 0)) : [];
  while (eq.length < 6) eq.push(0);
  return {
    trackId,
    gain: clampNum(s?.gain, 0, 1.5, 1),
    pan: clampNum(s?.pan, -1, 1, 0),
    eq,
  };
}

function sanitiseBus(raw: unknown, id: StudioBus['id']): StudioBus {
  const b = raw as Record<string, unknown> | null;
  const bus: StudioBus = { id, gain: clampNum(b?.gain, 0, 1.5, 1) };
  if (id === 'singer') bus.guideLevel = clampNum(b?.guideLevel, 0, 1, 0.15);
  if (id === 'master') bus.targetLufs = clampNum(b?.targetLufs, -60, 0, -14);
  return bus;
}

/** Load-time migration: returns a complete, valid timeline. A stored v1
 *  timeline is sanitised and repaired (missing canonical tracks/strips/buses
 *  are added back); anything else → a default built from the seed. */
export function migrateTimeline(raw: unknown, seed: TimelineSeed = {}): StudioTimeline {
  const tl = raw as Record<string, unknown> | null;
  if (!tl || typeof tl !== 'object' || tl.v !== STUDIO_TIMELINE_V || !Array.isArray(tl.tracks)) {
    return defaultTimeline(seed);
  }
  const tracks = (tl.tracks as unknown[]).map(sanitiseTrack).filter((t): t is StudioTrack => !!t);
  // Insert missing canonical tracks in canonical order; custom order respected.
  for (const type of TRACK_ORDER) {
    if (!tracks.some(t => t.type === type)) {
      const idx = tracks.findIndex(t => TRACK_ORDER.indexOf(t.type) > TRACK_ORDER.indexOf(type));
      const ins = defTrack(type);
      if (idx === -1) tracks.push(ins); else tracks.splice(idx, 0, ins);
    }
  }
  const trackIds = new Set(tracks.map(t => t.id));
  const clips = (Array.isArray(tl.clips) ? tl.clips : [])
    .map(c => sanitiseClip(c, trackIds)).filter((c): c is StudioClip => !!c);
  const markerSrc = Array.isArray(tl.markers) && tl.markers.length ? tl.markers : (seed.markers ?? []);
  const markers = markerSrc.map(sanitiseMarker).slice(0, 64);

  const rawStrips = (tl.mix as Record<string, unknown> | undefined)?.strips;
  const stripByTrack = new Map(
    (Array.isArray(rawStrips) ? rawStrips : [])
      .filter(s => typeof (s as Record<string, unknown>)?.trackId === 'string')
      .map(s => [String((s as Record<string, unknown>).trackId), s] as const),
  );
  const strips = tracks.map(t => sanitiseStrip(stripByTrack.get(t.id), t.id));
  const rawBuses = (tl.mix as Record<string, unknown> | undefined)?.buses;
  const busById = new Map(
    (Array.isArray(rawBuses) ? rawBuses : [])
      .map(b => [String((b as Record<string, unknown>)?.id), b] as const),
  );
  const buses: StudioBus[] = (['singer', 'preview', 'master'] as const)
    .map(id => sanitiseBus(busById.get(id), id));

  return { v: STUDIO_TIMELINE_V, tracks, clips, markers, mix: { strips, buses } };
}

// -- UltraStar field mapping ------------------------------------------------

function trackIdsOf(tl: StudioTimeline, type: StudioTrackType): Set<string> {
  return new Set(tl.tracks.filter(t => t.type === type).map(t => t.id));
}

/** First track of a type — canonical tracks are singletons. */
export function trackOf(tl: StudioTimeline, type: StudioTrackType): StudioTrack | undefined {
  return tl.tracks.find(t => t.type === type);
}

/** Immutable track patch — returns a new timeline for React state. */
export function updateTrack(tl: StudioTimeline, trackId: string, patch: Partial<StudioTrack>): StudioTimeline {
  return { ...tl, tracks: tl.tracks.map(t => (t.id === trackId ? { ...t, ...patch } : t)) };
}

/** Playback stem layer derived from track mute/solo — what the monitor and
 *  Stage mix path consume ('mix' = both stems audible). */
export type StemLayer = 'mix' | 'instrumental' | 'vocals';
export function layerFromTracks(tl: StudioTimeline): StemLayer {
  const vocal = trackOf(tl, 'vocalStem');
  const instr = trackOf(tl, 'instrumental');
  if (vocal?.solo) return 'vocals';
  if (instr?.solo) return 'instrumental';
  if (vocal?.mute && !instr?.mute) return 'instrumental';
  if (instr?.mute && !vocal?.mute) return 'vocals';
  return 'mix';
}

/** Track heights keyed the way studioLogic.laneHeights names its lanes —
 *  merges over the visibility prefs so a resized lane height persists in
 *  the project, not in user-global config. */
export function trackLaneHeights(tl: StudioTimeline): {
  lyricH?: number; vocalH?: number; instrH?: number; filmH?: number; markerH?: number;
} {
  const h = (type: StudioTrackType) => trackOf(tl, type)?.height || undefined;
  return {
    lyricH: h('lyrics'), vocalH: h('vocalStem'), instrH: h('instrumental'),
    filmH: h('video'), markerH: h('markers'),
  };
}

// -- mix -------------------------------------------------------------------

/** Centre frequency of each EQ band, lowest→highest. */
export const EQ_BANDS = [60, 230, 910, 3600, 8000, 14000] as const;

export function stripFor(tl: StudioTimeline, trackId: string): StudioMixStrip | undefined {
  return tl.mix.strips.find(s => s.trackId === trackId);
}

export function busFor(tl: StudioTimeline, id: StudioBus['id']): StudioBus | undefined {
  return tl.mix.buses.find(b => b.id === id);
}

export function updateStrip(tl: StudioTimeline, trackId: string, patch: Partial<Omit<StudioMixStrip, 'trackId'>>): StudioTimeline {
  return { ...tl, mix: { ...tl.mix, strips: tl.mix.strips.map(s => (s.trackId === trackId ? { ...s, ...patch } : s)) } };
}

export function updateBus(tl: StudioTimeline, id: StudioBus['id'], patch: Partial<Omit<StudioBus, 'id'>>): StudioTimeline {
  return { ...tl, mix: { ...tl.mix, buses: tl.mix.buses.map(b => (b.id === id ? { ...b, ...patch } : b)) } };
}

/** Fold the strip's 6-band EQ onto the monitor graph's 3 bands. */
export function eq6To3(eq: number[]): { low: number; mid: number; high: number } {
  const avg = (a: number, b: number) => Math.round(((eq[a] ?? 0) + (eq[b] ?? 0)) / 2);
  return { low: avg(0, 1), mid: avg(2, 3), high: avg(4, 5) };
}

/** Track type the monitor feed actually plays under a stem layer —
 *  its strip EQ/gain is what shapes the audible channel. */
export function audibleTrackType(layer: StemLayer): StudioTrackType {
  return layer === 'vocals' ? 'vocalStem' : layer === 'instrumental' ? 'instrumental' : 'original';
}

/** What the monitor hears: audible strip EQ folded to 3 bands, and strip ×
 *  preview × master gain. The Singer bus doesn't feed the editor monitor —
 *  it's what a singer hears on Stage. */
export function mixForLayer(tl: StudioTimeline, layer: StemLayer): { eq: { low: number; mid: number; high: number }; gain: number } {
  const strip = stripFor(tl, audibleTrackType(layer));
  return {
    eq: eq6To3(strip?.eq ?? []),
    gain: (strip?.gain ?? 1) * (busFor(tl, 'preview')?.gain ?? 1) * (busFor(tl, 'master')?.gain ?? 1),
  };
}

/** Primary video clip = first clip on a video-type track. */
export function videoClip(tl: StudioTimeline): StudioClip | undefined {
  const ids = trackIdsOf(tl, 'video');
  return tl.clips.find(c => ids.has(c.trackId));
}

/** Primary original-audio clip. */
export function originalClip(tl: StudioTimeline): StudioClip | undefined {
  const ids = trackIdsOf(tl, 'original');
  return tl.clips.find(c => ids.has(c.trackId));
}

/** Fold song-side media into the timeline when the edit list doesn't already
 *  carry it — used on fetch so a linked song's video/audio appear as clips.
 *  Non-destructive: never alters or removes an existing clip. */
export function seedMediaClips(tl: StudioTimeline, seed: TimelineSeed): void {
  if (seed.video && !videoClip(tl)) {
    const trackId = tl.tracks.find(t => t.type === 'video')?.id;
    if (trackId) {
      const g = gapToClip(seed.videoGapSec ?? 0);
      tl.clips.push({
        id: newId('c'), trackId, mediaId: seed.video,
        start: g.start, in: g.in,
        out: Math.max(g.in, seed.durSec ?? 0), offset: 0,
      });
    }
  }
  const orig = originalClip(tl);
  if (seed.audio && !orig) {
    const trackId = tl.tracks.find(t => t.type === 'original')?.id;
    if (trackId) {
      tl.clips.push({
        id: newId('c'), trackId, mediaId: seed.audio,
        start: 0, in: Math.max(0, seed.startSec ?? 0),
        out: Math.max(0, seed.endSec ?? seed.durSec ?? 0), offset: 0,
      });
    }
  } else if (orig) {
    // #START/#END → trim points, only while the clip is untrimmed (0 = unset).
    if (!orig.in && seed.startSec) orig.in = Math.max(0, seed.startSec);
    if (!orig.out && seed.endSec) orig.out = Math.max(0, seed.endSec);
  }
}

/** #VIDEOGAP — media clock minus timeline position: positive = the video
 *  runs ahead of the song (Stage plays videoT = songT + gap); negative =
 *  the clip starts later on the timeline. */
export function clipVideoGapSec(clip: StudioClip): number {
  return clip.in - clip.start + clip.offset;
}

/** Media-file time a clip shows at song time t — playhead inside a clip maps
 *  through trim + slip: mediaT = clip.in + (t - clip.start) + clip.offset. */
export function clipMediaSec(clip: StudioClip, songSec: number): number {
  return clip.in + (songSec - clip.start) + clip.offset;
}

/** Immutable clip patch. Trim edges stay ordered (in ≤ out) and in bounds. */
export function updateClip(tl: StudioTimeline, clipId: string, patch: Partial<StudioClip>): StudioTimeline {
  return {
    ...tl,
    clips: tl.clips.map(c => {
      if (c.id !== clipId) return c;
      const n = { ...c, ...patch };
      n.start = Math.max(0, n.start);
      n.in = Math.max(0, n.in);
      n.out = Math.max(n.in + 0.02, n.out);
      return n;
    }),
  };
}

/** Split a clip at a song-time position. The right half keeps the media
 *  in/out range shifted by the split point; returns a new timeline. */
export function splitClip(tl: StudioTimeline, clipId: string, atSec: number): StudioTimeline {
  const i = tl.clips.findIndex(c => c.id === clipId);
  const c = tl.clips[i];
  if (!c || atSec <= c.start + 0.02 || atSec >= c.start + (c.out - c.in) - 0.02) return tl;
  const cut = atSec - c.start;
  const right: StudioClip = { ...c, id: newId('c'), start: atSec, in: c.in + cut };
  const clips = [...tl.clips];
  clips.splice(i, 1, { ...c, out: c.in + cut }, right);
  return { ...tl, clips };
}

export function deleteClip(tl: StudioTimeline, clipId: string): StudioTimeline {
  return { ...tl, clips: tl.clips.filter(c => c.id !== clipId) };
}

/** Append a clip to a track. */
export function addClip(tl: StudioTimeline, clip: Omit<StudioClip, 'id'>): StudioTimeline {
  return { ...tl, clips: [...tl.clips, { ...clip, id: newId('c') }] };
}

/** Primary original-audio clip → #START/#END (seconds; 0 out = file end). */
export function songBoundsSec(tl: StudioTimeline): { startSec: number; endSec: number } {
  const clip = originalClip(tl);
  return { startSec: clip?.in ?? 0, endSec: clip?.out ?? 0 };
}
