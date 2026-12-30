import fs from 'node:fs';
import path from 'node:path';
import type { Song } from './types.js';

/**
 * Collections — smart/auto shelves for the Stage song selector.
 *
 * Kinds:
 *  - builtin: the classic smart playlists (Top Rated, Duets, Never Sung…)
 *  - auto:    rule sets (all/any) + generated shelves (decades, genres,
 *             artists, languages, soundtracks, crowd pleasers)
 *  - pack:    a match list of "Artist : Title" entries (curated imports)
 *  - manual:  a host-picked list of song ids
 *
 * Host controls (pin / hide / rename / add / remove) are stored as overrides
 * keyed on collection id, so generated shelves keep working as the library
 * changes while still being fully editable.
 */

export type CollectionKind = 'builtin' | 'auto' | 'pack' | 'manual';
export type CollectionSort = 'curated' | 'title' | 'rating' | 'plays' | 'recent' | 'shuffle';
export const COLLECTION_SORTS: readonly CollectionSort[] =
  ['curated', 'title', 'rating', 'plays', 'recent', 'shuffle'];
export type CollectionGenerator = 'decades' | 'genres' | 'languages' | 'artists';
export interface CollectionGenerators {
  decades: boolean;
  genres: boolean;
  languages: boolean;
  artists: boolean;
}
export const DEFAULT_COLLECTION_GENERATORS: CollectionGenerators = {
  decades: true, genres: true, languages: true, artists: true,
};
export const isCollectionSort = (value: unknown): value is CollectionSort =>
  typeof value === 'string' && COLLECTION_SORTS.includes(value as CollectionSort);

export type RuleField =
  | 'year' | 'decade' | 'artist' | 'genre' | 'language' | 'tag' | 'album'
  | 'duet' | 'neverSung' | 'sungTonight' | 'plays' | 'bestScore' | 'bpm' | 'difficulty' | 'length';

export type RuleOp = 'eq' | 'ne' | 'in' | 'gte' | 'lte' | 'contains' | 'range';

export interface CollectionRule {
  field: RuleField;
  op: RuleOp;
  value: string | number | boolean | (string | number)[];
}

export interface Collection {
  id: string;
  name: string;
  kind: CollectionKind;
  icon?: string;
  /** 'all' = every rule must match, 'any' = at least one */
  match?: 'all' | 'any';
  rules?: CollectionRule[];
  /** pack: "Artist : Title" entries to match */
  entries?: string[];
  /** manual/pack: explicit song ids */
  songIds?: string[];
  /** minimum size before the shelf shows — default 5 */
  minSongs?: number;
  sort?: CollectionSort;
}

export interface CollectionOverride {
  coverVersion?: number;
  sort?: CollectionSort;
  pinned?: boolean;
  hidden?: boolean;
  name?: string;
  add?: string[];
  remove?: string[];
}

export interface EvaluatedCollection {
  coverVersion?: number;
  sort?: CollectionSort;
  hidden?: boolean;
  onStage?: boolean;
  generator?: CollectionGenerator;
  generatorEnabled?: boolean;
  minSongs: number;
  reason?: string;
  id: string;
  name: string;
  kind: CollectionKind;
  icon?: string;
  songIds: string[];
  /** pack: entries that matched (of entries.length) */
  matched?: number;
  pinned: boolean;
  /** custom (non-generated) collection — editable/deletable */
  custom: boolean;
}

export interface CollectionCtx {
  songs: Song[];
  /** songId -> times sung */
  plays: Map<string, number>;
  /** songId -> last sung timestamp */
  lastSungAt: Map<string, number>;
  /** songId -> vote count this session */
  votes: Map<string, number>;
  /** "artist::title" (lower) -> best score */
  best: Map<string, { score: number; player: string; date: number }>;
  now: number;
}

// ---------- normalisation ----------

const ACCENT_RE = /[̀-ͯ]/g;
export function normText(s: string): string {
  return s
    .normalize('NFD').replace(ACCENT_RE, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const GENRE_ALIASES: Record<string, string> = {
  'r and b/soul': 'r&b/soul',
  'r&b & soul': 'r&b/soul',
  'hip hop/rap': 'hip-hop/rap',
};
const GENRE_LABELS: Record<string, string> = {
  'r&b/soul': 'R&B/Soul',
  'hip-hop/rap': 'Hip-Hop/Rap',
};

export function genreKey(value: string): string {
  const normalized = normText(value).replace(/\s*\/\s*/g, '/').replace(/\s*-\s*/g, '-');
  return GENRE_ALIASES[normalized] ?? normalized;
}

function genreValues(value: string): string[] {
  return value.split(/[,;]/).map(genreKey).filter(Boolean);
}

function genreLabel(key: string, songs: Song[]): string {
  if (GENRE_LABELS[key]) return GENRE_LABELS[key];
  const raw = songs.flatMap(s => s.genre.split(/[,;]/))
    .map(value => value.trim()).find(value => genreKey(value) === key);
  return raw || key.replace(/\b[a-z]/g, char => char.toUpperCase());
}

export function languageLabel(value: string): string {
  const raw = value.trim();
  if (!raw) return '';
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(raw)) {
    try {
      const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(raw);
      if (label && label.toLowerCase() !== raw.toLowerCase()) return label;
    } catch { /* retain the source label for unknown codes */ }
  }
  return raw.replace(/\b[a-z]/g, char => char.toUpperCase());
}

function languageKey(value: string): string {
  return normText(languageLabel(value));
}

const FEAT_SPLIT = /\s+(?:feat\.?|featuring|ft\.?|with|duet with)\s+/i;
const BRACKET_TAIL = /\s*[\[({][^\])}]*[\])}]\s*$/;
const DUET_TAG = /\s*[\[(-]\s*duet\s*[\])-]?\s*$/i;

/** Loose artist key — case/accents/feat-credits/brackets/'The' folded away. */
export function normArtist(s: string): string {
  let a = normText(s).split(FEAT_SPLIT)[0] ?? normText(s);
  a = a.replace(/\s*&\s*/g, ' and ');
  return a.replace(/^the\s+/, '');
}

/** Loose title key — drops "(live)", "[duet]", "feat …" tails. */
export function normTitle(s: string): string {
  let t = normText(s).replace(DUET_TAG, '');
  t = t.split(FEAT_SPLIT)[0] ?? t;
  let prev = '';
  while (prev !== t) { prev = t; t = t.replace(BRACKET_TAIL, '').trim(); }
  return t;
}

/** "Artist : Title" match key used for pack entries + cross-version dedupe. */
export function songKey(artist: string, title: string): string {
  return `${normArtist(artist)}::${normTitle(title)}`;
}

const realBpm = (s: Song) => (s.bpm && s.bpm > 240 ? s.bpm / 4 : s.bpm ?? 0);
const decadeOf = (s: Song) => (/^\d{4}$/.test(s.year || '') ? `${Math.floor(Number(s.year) / 10) * 10}s` : null);

// ---------- rule evaluation ----------

function ruleValues(s: Song, ctx: CollectionCtx, field: RuleField): (string | number | boolean)[] {
  switch (field) {
    case 'year': return /^\d{4}$/.test(s.year || '') ? [Number(s.year)] : [];
    case 'decade': { const d = decadeOf(s); return d ? [d] : []; }
    case 'artist': return [normArtist(s.artist)];
    case 'genre': return genreValues(s.genre || '');
    case 'language': return (s.languages.length ? s.languages : [s.language]).map(languageKey).filter(Boolean);
    case 'tag': return (s.tags || []).map(t => normText(t)).filter(Boolean);
    case 'album': return s.album ? [normText(s.album)] : [];
    case 'duet': return [!!s.duet];
    case 'neverSung': return [(ctx.plays.get(s.id) ?? 0) === 0];
    case 'sungTonight': return [ctx.now - (ctx.lastSungAt.get(s.id) ?? 0) < 16 * 3600_000];
    case 'plays': return [ctx.plays.get(s.id) ?? 0];
    case 'bestScore': return [ctx.best.get(songKey(s.artist, s.title))?.score ?? 0];
    case 'bpm': return realBpm(s) ? [realBpm(s)] : [];
    case 'difficulty': return s.noteCount ? [Math.min(5, Math.round(s.noteCount / 120))] : [];
    case 'length': return (s.lengthMs ?? s.estLengthMs) ? [((s.lengthMs ?? s.estLengthMs) as number) / 1000] : [];
  }
}

export function matchRule(s: Song, ctx: CollectionCtx, r: CollectionRule): boolean {
  const vals = ruleValues(s, ctx, r.field);
  if (!vals.length) return r.op === 'ne';
  const want = Array.isArray(r.value) ? r.value : [r.value];
  const wants = want.map(v => typeof v === 'string'
    ? r.field === 'genre' ? genreKey(v) : r.field === 'language' ? languageKey(v) : normText(v)
    : v);
  switch (r.op) {
    case 'eq': return vals.some(v => wants.some(w => v === w));
    case 'ne': return !vals.some(v => wants.some(w => v === w));
    case 'in': return vals.some(v => wants.some(w => v === w));
    case 'contains':
      return vals.some(v => typeof v === 'string' && wants.some(w => typeof w === 'string' && v.includes(w)));
    case 'gte': return vals.some(v => typeof v === 'number' && wants.some(w => typeof w === 'number' && v >= w));
    case 'lte': return vals.some(v => typeof v === 'number' && wants.some(w => typeof w === 'number' && v <= w));
    case 'range': {
      const [lo, hi] = wants.map(w => Number(w));
      return vals.some(v => typeof v === 'number' && v >= lo && v <= hi);
    }
  }
}

/** Pack entries that don't resolve to a library song — "collection gaps". */
export function missingPackEntries(col: Collection, ctx: CollectionCtx): { artist: string; title: string }[] {
  if (col.kind !== 'pack') return [];
  const owned = new Set(ctx.songs.map(s => songKey(s.artist, s.title)));
  const out: { artist: string; title: string }[] = [];
  for (const e of col.entries ?? []) {
    const i = e.indexOf(':');
    if (i === -1) continue;
    const artist = e.slice(0, i).trim();
    const title = e.slice(i + 1).trim();
    if (artist && title && !owned.has(songKey(artist, title))) out.push({ artist, title });
  }
  return out;
}

/** Evaluate one collection definition to a set of song ids (overrides applied by caller). */
export function evalCollection(col: Collection, ctx: CollectionCtx): { ids: Set<string>; matched?: number } {
  if (col.kind === 'pack') {
    const wanted = new Map<string, string>();
    for (const s of ctx.songs) wanted.set(songKey(s.artist, s.title), s.id);
    const ids = new Set<string>();
    let matched = 0;
    for (const e of col.entries ?? []) {
      const i = e.indexOf(':');
      if (i === -1) continue;
      const id = wanted.get(songKey(e.slice(0, i).trim(), e.slice(i + 1).trim()));
      if (id) { ids.add(id); matched++; }
    }
    return { ids, matched };
  }
  if (col.kind === 'manual') {
    const known = new Set(ctx.songs.map(s => s.id));
    return { ids: new Set((col.songIds ?? []).filter(id => known.has(id))) };
  }
  const rules = col.rules ?? [];
  const ids = new Set<string>();
  if (!rules.length) return { ids };
  for (const s of ctx.songs) {
    const hits = rules.map(r => matchRule(s, ctx, r));
    if ((col.match === 'any' ? hits.some(Boolean) : hits.every(Boolean))) ids.add(s.id);
  }
  return { ids };
}

// ---------- generated auto shelves ----------

const ICONS = {
  decade: 'bi-vinyl-fill', genre: 'bi-music-note-beamed', language: 'bi-globe2',
  artist: 'bi-person-fill', soundtrack: 'bi-film', crowd: 'bi-people-fill', top: 'bi-trophy-fill',
};

export const MIN_SONGS = 5;

/** Built-in shelves — the classic smart playlists promoted to collections. */
export function builtinCollections(): Collection[] {
  return [
    { id: 'builtin:top-rated', name: 'Top Rated', kind: 'builtin', icon: 'bi-trophy-fill', rules: [{ field: 'bestScore', op: 'gte', value: 1 }], minSongs: 1 },
    { id: 'builtin:quick-hits', name: 'Quick Hits', kind: 'builtin', icon: 'bi-lightning-fill', rules: [{ field: 'length', op: 'lte', value: 210 }], minSongs: 3 },
    { id: 'builtin:dance-floor', name: 'Dance Floor', kind: 'builtin', icon: 'bi-music-note-beamed', rules: [{ field: 'bpm', op: 'gte', value: 115 }], minSongs: 3 },
    { id: 'builtin:slow-jams', name: 'Slow Jams', kind: 'builtin', icon: 'bi-moon-stars-fill', rules: [{ field: 'bpm', op: 'lte', value: 95 }, { field: 'bpm', op: 'gte', value: 1 }], minSongs: 3 },
    { id: 'builtin:easy-warmup', name: 'Easy Warm-Up', kind: 'builtin', icon: 'bi-emoji-smile', rules: [{ field: 'difficulty', op: 'lte', value: 2 }], minSongs: 3 },
    { id: 'builtin:fresh-cuts', name: 'Fresh Cuts', kind: 'builtin', icon: 'bi-stars', rules: [{ field: 'plays', op: 'gte', value: 0 }], minSongs: 0 },
    { id: 'builtin:duets', name: 'Duets', kind: 'builtin', icon: 'bi-people-fill', rules: [{ field: 'duet', op: 'eq', value: true }], minSongs: 1 },
    { id: 'builtin:never-sung', name: 'Never Sung', kind: 'builtin', icon: 'bi-stars', rules: [{ field: 'neverSung', op: 'eq', value: true }], minSongs: 3 },
    { id: 'builtin:sung-tonight', name: 'Sung Tonight', kind: 'builtin', icon: 'bi-moon-fill', rules: [{ field: 'sungTonight', op: 'eq', value: true }], minSongs: 1 },
    { id: 'builtin:top-voted', name: 'Top Voted', kind: 'builtin', icon: 'bi-hand-thumbs-up-fill', rules: [{ field: 'plays', op: 'gte', value: -1 }], minSongs: 1 },
  ];
}

/** Auto shelves generated from the library; management views include undersized groups. */
export function generatedCollections(ctx: CollectionCtx, includeSmall = false): Collection[] {
  const out: Collection[] = [];
  const count = <K extends string>(key: (s: Song) => K | K[] | null) => {
    const m = new Map<K, number>();
    for (const s of ctx.songs) {
      const ks = key(s);
      for (const k of (Array.isArray(ks) ? ks : [ks])) if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };

  for (const [dec] of count(decadeOf)) {
    out.push({
      id: `auto:decade:${dec}`, name: `${dec} Classics`, kind: 'auto', icon: ICONS.decade,
      rules: [{ field: 'decade', op: 'eq', value: dec }],
    });
  }
  for (const [g, n] of count(s => genreValues(s.genre || ''))) {
    if (!includeSmall && n < MIN_SONGS) continue;
    const label = genreLabel(g, ctx.songs);
    out.push({
      id: `auto:genre:${g}`, name: `${label}`, kind: 'auto', icon: ICONS.genre,
      rules: [{ field: 'genre', op: 'eq', value: g }],
    });
  }
  for (const [l, n] of count(s => (s.languages.length ? s.languages : [s.language]).map(normText).filter(Boolean))) {
    if (!includeSmall && n < MIN_SONGS) continue;
    out.push({
      id: `auto:lang:${l}`, name: `Songs in ${languageLabel(l)}`, kind: 'auto', icon: ICONS.language,
      rules: [{ field: 'language', op: 'eq', value: l }],
    });
  }
  for (const [a, n] of count(s => normArtist(s.artist))) {
    if (!includeSmall && n < MIN_SONGS) continue;
    if (!a) continue;
    const label = ctx.songs.find(s => normArtist(s.artist) === a)?.artist.trim() ?? a;
    out.push({
      id: `auto:artist:${a}`, name: `${label} Essentials`, kind: 'auto', icon: ICONS.artist,
      rules: [{ field: 'artist', op: 'eq', value: a }],
    });
  }
  // Soundtracks — album/tag/genre mentions, or the "Musical"/"Soundtrack" tags
  out.push({
    id: 'auto:soundtrack', name: 'Movie & Musical Soundtracks', kind: 'auto', icon: ICONS.soundtrack, match: 'any',
    rules: [
      { field: 'album', op: 'contains', value: 'soundtrack' },
      { field: 'genre', op: 'contains', value: 'soundtrack' },
      { field: 'genre', op: 'contains', value: 'musical' },
      { field: 'tag', op: 'contains', value: 'soundtrack' },
      { field: 'tag', op: 'contains', value: 'musical' },
      { field: 'tag', op: 'contains', value: 'disney' },
    ],
  });
  // Behaviour shelves
  out.push({
    id: 'auto:crowd', name: 'Crowd Pleasers', kind: 'auto', icon: ICONS.crowd,
    rules: [{ field: 'plays', op: 'gte', value: 3 }], minSongs: 1,
  });
  out.push({
    id: 'auto:top20', name: 'Your Top 20', kind: 'auto', icon: ICONS.top,
    rules: [{ field: 'bestScore', op: 'gte', value: 1 }], minSongs: 1,
  });
  return out;
}

// ---------- evaluation + overrides ----------

const SORTED_KIND: Record<string, (a: Song, b: Song, ctx: CollectionCtx) => number> = {
  'builtin:top-rated': (a, b, c) => (c.best.get(songKey(b.artist, b.title))?.score ?? 0) - (c.best.get(songKey(a.artist, a.title))?.score ?? 0),
  'builtin:fresh-cuts': (a, b) => b.modified - a.modified,
  'auto:top20': (a, b, c) => (c.best.get(songKey(b.artist, b.title))?.score ?? 0) - (c.best.get(songKey(a.artist, a.title))?.score ?? 0),
  'auto:crowd': (a, b, c) => (c.plays.get(b.id) ?? 0) - (c.plays.get(a.id) ?? 0),
  'builtin:sung-tonight': (a, b, c) => (c.lastSungAt.get(b.id) ?? 0) - (c.lastSungAt.get(a.id) ?? 0),
};

function defaultSort(col: Collection): CollectionSort | undefined {
  if (col.kind === 'manual' || col.kind === 'pack') return 'curated';
  if (col.id === 'builtin:top-voted' || col.id === 'builtin:fresh-cuts') return undefined;
  if (col.id === 'auto:crowd') return 'plays';
  if (col.id === 'builtin:sung-tonight') return 'recent';
  if (col.id === 'builtin:top-rated' || col.id === 'auto:top20' || col.id.startsWith('auto:artist:')) return 'rating';
  return 'title';
}

function scoreOf(song: Song, ctx: CollectionCtx): number {
  return ctx.best.get(songKey(song.artist, song.title))?.score ?? 0;
}

function shuffleRank(seed: string, id: string): number {
  let hash = 2166136261;
  for (const char of `${seed}:${id}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function sortSongs(songs: Song[], mode: CollectionSort, collectionId: string, ctx: CollectionCtx): Song[] {
  if (mode === 'curated') return songs;
  if (mode === 'shuffle') {
    const seed = `${collectionId}:${Math.floor(ctx.now / 1000)}`;
    return songs.sort((a, b) => shuffleRank(seed, a.id) - shuffleRank(seed, b.id));
  }
  return songs.sort((a, b) => {
    if (mode === 'title') return a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist);
    if (mode === 'rating') return scoreOf(b, ctx) - scoreOf(a, ctx)
      || (ctx.plays.get(b.id) ?? 0) - (ctx.plays.get(a.id) ?? 0)
      || a.title.localeCompare(b.title);
    if (mode === 'plays') return (ctx.plays.get(b.id) ?? 0) - (ctx.plays.get(a.id) ?? 0)
      || a.title.localeCompare(b.title);
    return (ctx.lastSungAt.get(b.id) ?? 0) - (ctx.lastSungAt.get(a.id) ?? 0)
      || a.title.localeCompare(b.title);
  });
}

function generatorFor(col: Collection): CollectionGenerator | undefined {
  if (col.id.startsWith('auto:decade:')) return 'decades';
  if (col.id.startsWith('auto:genre:')) return 'genres';
  if (col.id.startsWith('auto:lang:')) return 'languages';
  if (col.id.startsWith('auto:artist:')) return 'artists';
  return undefined;
}

const GENERATOR_LABEL: Record<CollectionGenerator, string> = {
  decades: 'Decade', genres: 'Genre', languages: 'Language', artists: 'Artist',
};

export function evaluateAll(
  custom: Collection[],
  overrides: Record<string, CollectionOverride>,
  ctx: CollectionCtx,
  manage = false,
  generators: CollectionGenerators = DEFAULT_COLLECTION_GENERATORS,
): EvaluatedCollection[] {
  const all = [...builtinCollections(), ...generatedCollections(ctx, manage), ...custom];
  const byId = new Map(ctx.songs.map(s => [s.id, s]));
  const out: EvaluatedCollection[] = [];
  for (const col of all) {
    const ov = overrides[col.id];
    if (ov?.hidden && !manage) continue;
    const generator = generatorFor(col);
    const generatorEnabled = !generator || generators[generator];
    if (!generatorEnabled && !manage) continue;
    const { ids, matched } = evalCollection(col, ctx);
    for (const id of ov?.remove ?? []) ids.delete(id);
    for (const id of ov?.add ?? []) if (byId.has(id)) ids.add(id);
    const min = col.minSongs ?? MIN_SONGS;
    if (ids.size < min && !manage) continue;
    // Manual and pack collections default to their source order; all others keep
    // their existing smart-shelf order unless a host explicitly selects a sort.
    let ordered: Song[] = [...ids].map(id => byId.get(id)!).filter(Boolean);
    const sort = ov?.sort ?? col.sort ?? defaultSort(col);
    if (sort) ordered = sortSongs(ordered, sort, col.id, ctx);
    else if (col.id === 'builtin:top-voted') ordered = ordered.filter(s => (ctx.votes.get(s.id) ?? 0) > 0)
      .sort((a, b) => (ctx.votes.get(b.id) ?? 0) - (ctx.votes.get(a.id) ?? 0));
    else {
      const sortFn = SORTED_KIND[col.id];
      ordered = sortFn ? ordered.sort((a, b) => sortFn(a, b, ctx)) : ordered.sort((a, b) => a.title.localeCompare(b.title));
    }
    if (col.id === 'auto:top20' || col.id === 'builtin:fresh-cuts') ordered = ordered.slice(0, col.id === 'auto:top20' ? 20 : 40);
    const onStage = !ov?.hidden && generatorEnabled && ids.size >= min && ordered.length > 0;
    if (!onStage && !manage) continue;
    const reason = onStage ? undefined
      : ov?.hidden ? 'Hidden from Stage'
        : !generatorEnabled ? `Automatic ${GENERATOR_LABEL[generator!]} shelves are turned off`
          : ids.size < min ? `${ids.size} matching songs; ${min} required`
            : 'No matching songs in your library';
    out.push({
      ...(manage ? {
        hidden: !!ov?.hidden,
        onStage,
        ...(generator ? { generator, generatorEnabled } : {}),
        minSongs: min,
        ...(reason ? { reason } : {}),
      } : { minSongs: min }),
      ...(ov?.coverVersion ? { coverVersion: ov.coverVersion } : {}),
      ...(sort ? { sort } : {}),
      id: col.id,
      name: ov?.name || col.name,
      kind: col.kind,
      icon: col.icon,
      songIds: ordered.map(s => s.id),
      ...(col.kind === 'pack' ? { matched } : {}),
      pinned: ov?.pinned ?? false,
      custom: col.kind === 'manual' || col.kind === 'pack' || custom.some(c => c.id === col.id && col.kind === 'auto'),
    });
  }
  out.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || a.name.localeCompare(b.name));
  return out;
}

// ---------- persistence ----------

export interface CollectionsStore {
  schemaVersion: 2;
  collections: Collection[];
  overrides: Record<string, CollectionOverride>;
  generators: CollectionGenerators;
}

export class CollectionsRepo {
  private file: string;
  data: CollectionsStore = {
    schemaVersion: 2,
    collections: [],
    overrides: {},
    generators: { ...DEFAULT_COLLECTION_GENERATORS },
  };
  constructor(dataDir: string) {
    this.file = path.join(dataDir, '.ultraqueue-collections.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<CollectionsStore>;
      if (Array.isArray(raw.collections)) this.data.collections = raw.collections.filter(c => c && typeof c.id === 'string' && typeof c.name === 'string');
      if (raw.overrides && typeof raw.overrides === 'object') this.data.overrides = raw.overrides;
      if (raw.generators && typeof raw.generators === 'object') {
        for (const key of Object.keys(DEFAULT_COLLECTION_GENERATORS) as CollectionGenerator[]) {
          if (typeof raw.generators[key] === 'boolean') this.data.generators[key] = raw.generators[key]!;
        }
      }
    } catch { /* fresh */ }
  }
  save() {
    const temp = `${this.file}.tmp`;
    const backup = `${this.file}.bak`;
    const backupTemp = `${backup}.tmp`;
    this.data.schemaVersion = 2;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(this.data, null, 1));
      if (fs.existsSync(this.file)) {
        fs.copyFileSync(this.file, backupTemp);
        fs.renameSync(backupTemp, backup);
      }
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* keep the prior file intact */ }
      try { fs.rmSync(backupTemp, { force: true }); } catch { /* keep the prior backup intact */ }
    }
  }
}

// ---------- answer/title normalisation shared with Hit List ----------

/** Compare a typed guess to an answer — ignores case, accents, punctuation,
 *  leading "the", feat. credits and bracketed suffixes. */
export function looseEq(guess: string, answer: string): boolean {
  return normText(guess).replace(/[^a-z0-9 ]/g, '').replace(/^the\s+/, '')
    === normText(answer).replace(/[^a-z0-9 ]/g, '').replace(/^the\s+/, '');
}
