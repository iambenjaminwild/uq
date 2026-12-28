/** Differential conformance check: runs identical cases through the TS
 *  implementations (server/hitlist.ts, collections.ts, importer.ts) and the
 *  Rust uqcore-cli binary, deep-diffing outputs.
 *    cargo build -p uq-core --bin uqcore-cli   (or set UQCORE_BIN)
 *    npx tsx scripts/uqcore-diff.ts */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  matchTitle, matchArtist, scoreAnswer, buzzerPoints, chartPoints,
  buildHitListTeams, planRounds, clipSpec,
} from '../server/hitlist';
import { evalCollection } from '../server/collections';
import {
  parseUltToStructured, serializeStructuredToUlt, mergeEditableUlt,
} from '../server/importer';
import { normText, normArtist, normTitle, songKey } from '../server/collections';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.UQCORE_BIN
  ?? path.join(ROOT, 'crates/target/debug/uqcore-cli');

function rust(op: Record<string, unknown>): unknown {
  const out = execFileSync(BIN, [], { input: JSON.stringify(op), encoding: 'utf8' });
  return JSON.parse(out);
}

// TS parseUlt returns part 1|2|'both' — the CLI emits 1|2|0; normalise.
function tsParse(txt: string, durationS?: number) {
  const p = parseUltToStructured(txt, durationS === undefined ? undefined : { durationS });
  return {
    bpm: p.bpm, gapMs: p.gapMs, duet: p.duet, duetP1: p.duetP1, duetP2: p.duetP2,
    phrases: p.phrases.map(ph => ({
      part: ph.part === 'both' ? 0 : ph.part,
      notes: ph.notes.map(n => ({ type: n.type, start: n.start, duration: n.duration, pitch: n.pitch, text: n.text })),
    })),
  };
}

// Shared seeded LCG (Numerical Recipes) — both sides use the same stream.
function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

let pass = 0, fail = 0;
// Deep-canonicalise: sorted object keys, drop null/undefined object fields
// (serde_json emits null for Option::None; TS omits undefined props).
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined && x !== null) o[k] = canon(x);
    }
    return o;
  }
  return v;
}
function check(name: string, tsVal: unknown, rsVal: unknown) {
  const a = JSON.stringify(canon(tsVal)), b = JSON.stringify(canon(rsVal));
  if (a === b) { pass++; return; }
  fail++;
  console.log(`✗ ${name}`);
  console.log(`  ts: ${a.length > 300 ? a.slice(0, 300) + '…' : a}`);
  console.log(`  rs: ${b.length > 300 ? b.slice(0, 300) + '…' : b}`);
}

// ---------- fixtures ----------

const FALLBACK = `#ARTIST:Round Trip\n#TITLE:Semantics Song\n#MP3:song.mp3\n#COVER:cover.jpg\n#VIDEO:clip.mp4\n#VIDEOGAP:1.50\n#BPM:300.00\n#GAP:33920\n#YEAR:2020\n#GENRE:Pop\n#LANGUAGE:English\n#EDITION:Test\n#TAGS:fixture\n: 0 4 60 Hel\n: 4 4 62 ~lo\n* 8 8 64 world\nF 16 4 58 yeah\n- 20\n: 24 6 63 second\n: 30 2 65 ~line\n- 32\nP1\n: 40 4 60 duet one\n- 44\nP2\n: 40 4 67 duet two\nE\n`;
const FIXTURE = (() => {
  // The round-trip fixture text is inlined in server/roundTrip.test.ts — if a
  // fixture file exists prefer it, else use the same canonical content.
  const p = path.join(ROOT, 'server', '__fixtures__', 'roundtrip.ult.txt');
  try { return fs.readFileSync(p, 'utf8'); } catch { return FALLBACK; }
})();

// ---------- matching / scoring cases ----------

const TITLE_PAIRS: [string, string][] = [
  ['Bohemian Rhapsody', 'Bohemian Rhapsody'], ['bohemian', 'Bohemian Rhapsody'],
  ['waterloo sunset', 'Waterloo Sunset'], ['Waterloo - Remastered', 'Waterloo'],
  ['song live', 'Song (Live)'], ['Song', 'Song (Remastered 2011)'],
  ['love', 'Love Yourself'], ['dancing', 'Dancing Queen'], ['', 'Anything'],
  ['the a team', 'The A Team'], ['a team', 'The A Team'], ['halo', 'Halo (Remix)'],
  ['Beyonce', 'Beyoncé'], ['Cafe del Mar', 'Café del Mar'],
  ['sweet child', "Sweet Child o' Mine"], ['sweet child o mine', "Sweet Child O' Mine"],
  ['dont stop', "Don't Stop Believin'"], ['its my life', "It's My Life"],
  ['song title feat', 'Song Title (feat. X)'], ['remix', 'Title - Remix'],
];
for (const [g, t] of TITLE_PAIRS) check(`matchTitle ${g}→${t}`, matchTitle(g, t), rust({ op: 'matchTitle', guess: g, title: t }));

const ARTIST_PAIRS: [string, string][] = [
  ['queen', 'Queen'], ['the beatles', 'Beatles'], ['Elvis Presley', 'Elvis Presley vs JXL'],
  ['BTS', 'BTS (방탄소년단)'], ['방탄소년단', 'BTS (방탄소년단)'],
  ['abba', 'Queen'], ['earth wind fire', 'Earth, Wind & Fire'],
  ['guns n roses', "Guns N' Roses"], ['jayz', 'Jay-Z'], ['jay z', 'Jay-Z'],
  ['coldplay', 'Coldplay feat. Rihanna'], ['rihanna', 'Coldplay feat. Rihanna'],
];
for (const [g, a] of ARTIST_PAIRS) check(`matchArtist ${g}→${a}`, matchArtist(g, a), rust({ op: 'matchArtist', guess: g, artist: a }));

const SCORE_CASES: [string, string, string, string][] = [
  ['Song', 'Artist', 'Song', 'Artist'], ['song', 'wrong', 'Song', 'Artist'],
  ['x', 'y', 'Song', 'Artist'], ['Waterloo', 'abba', 'Waterloo (Live)', 'ABBA'],
];
for (const [sg, ag, t, a] of SCORE_CASES)
  check(`scoreAnswer ${sg}/${ag}`, scoreAnswer(sg, ag, t, a), rust({ op: 'scoreAnswer', songGuess: sg, artistGuess: ag, title: t, artist: a }));

for (const el of [0, 500, 2500, 5000, 9999, 10000, 15000])
  check(`buzzerPoints ${el}`, buzzerPoints(el, 10000), rust({ op: 'buzzerPoints', elapsedMs: el, clipMs: 10000, max: 1200, floor: 400 }));
for (const el of [0, 4999, 5000, 7000, 12000, 30000])
  check(`chartPoints ${el}`, chartPoints(el), rust({ op: 'chartPoints', elapsedMs: el }));

for (const s of ['  Héllo   WÖRLD ', 'Beyoncé', 'The Beatles', 'AC/DC', "Don't Stop", 'Ündër']) {
  check(`normText ${s}`, normText(s), rust({ op: 'normText', s }));
  check(`normArtist ${s}`, normArtist(s), rust({ op: 'normArtist', s }));
  check(`normTitle ${s}`, normTitle(s), rust({ op: 'normTitle', s }));
}
check('songKey', songKey('The Queen', 'Bohemian Rhapsody (Remastered)'),
  rust({ op: 'songKey', artist: 'The Queen', title: 'Bohemian Rhapsody (Remastered)' }));

// ---------- teams / planning ----------

const PLAYERS = [
  { id: 'a', name: 'Ben' }, { id: 'b', name: 'Sam' }, { id: 'c', name: 'Jo' },
  { id: 'd', name: 'Kit' }, { id: 'e', name: 'Rae' },
];
for (const mode of ['solo', 'pairs', 'teams'] as const) {
  for (const [picks, names] of [
    [{}, {}],
    [{ a: 'team-2', b: 'team-2' }, {}],
    [{}, { 'team-1': 'Winners' }],
    [{ a: 'team-1', e: 'team-9' }, { 'team-2': 'Losers' }],
  ]) {
    check(
      `teams ${mode} ${JSON.stringify(picks)}${JSON.stringify(names)}`,
      buildHitListTeams(mode, PLAYERS, picks, names).map(t => ({ id: t.id, name: t.name, color: t.color, playerIds: t.playerIds })),
      rust({ op: 'buildTeams', mode, players: PLAYERS, picks, names }),
    );
  }
}

const IDS = Array.from({ length: 20 }, (_, i) => `song-${i}`);
for (const seed of [1, 7, 42, 999]) {
  const tsPlan = planRounds(IDS, {}, lcg(seed));
  check(`planRounds seed ${seed}`, tsPlan, rust({ op: 'planRounds', songIds: IDS, seed }));
}
for (const kind of ['five', 'buzzer', 'intros', 'chart'] as const) {
  for (const len of [0, 60_000, 200_000, 400_000])
    check(`clipSpec ${kind} ${len}`, clipSpec(kind, len), rust({ op: 'clipSpec', kind, lengthMs: len }));
}

// ---------- UltraStar parse / serialise / merge ----------

check('parseUlt fixture', tsParse(FIXTURE), rust({ op: 'parseUlt', txt: FIXTURE }));
check('parseUlt fixture dur', tsParse(FIXTURE, 125), rust({ op: 'parseUlt', txt: FIXTURE, durationS: 125 }));
check('parseUlt duet', tsParse(`#ARTIST:A\n#TITLE:T\n#MP3:x.mp3\n#BPM:480\n: 0 4 60 solo\n- 4\nP1\n: 8 4 60 together\n- 12\nP2\n: 8 4 67 together\n- 12\nP1\n: 16 4 60 mine\n- 20\nP2\n: 24 4 67 yours\nE\n`),
  rust({ op: 'parseUlt', txt: `#ARTIST:A\n#TITLE:T\n#MP3:x.mp3\n#BPM:480\n: 0 4 60 solo\n- 4\nP1\n: 8 4 60 together\n- 12\nP2\n: 8 4 67 together\n- 12\nP1\n: 16 4 60 mine\n- 20\nP2\n: 24 4 67 yours\nE\n` }));

const parsed = parseUltToStructured(FIXTURE);
check('serializeUlt', serializeStructuredToUlt({
  artist: 'Round Trip', title: 'Semantics Song', album: 'The Album',
  bpm: parsed.bpm, gapMs: parsed.gapMs, mp3: 'song.mp3', cover: 'cover.jpg',
  video: 'clip.mp4', year: '2020', genre: 'Pop', language: 'English',
  edition: 'Test', duet: { p1: 'Alice', p2: 'Bob' }, creator: 'Test', comment: 'hi', tags: 'fixture',
  phrases: parsed.phrases,
}), rust({
  op: 'serializeUlt', artist: 'Round Trip', title: 'Semantics Song', album: 'The Album',
  bpm: parsed.bpm, gapMs: parsed.gapMs, mp3: 'song.mp3', cover: 'cover.jpg',
  video: 'clip.mp4', year: '2020', genre: 'Pop', language: 'English',
  edition: 'Test', duet: { p1: 'Alice', p2: 'Bob' }, creator: 'Test', comment: 'hi', tags: 'fixture',
  phrases: parsed.phrases,
}));

const mergeOrig = '#ARTIST:Old\n#TITLE:Old T\n#MP3:keep.mp3\n#VIDEOGAP:1.50\n#AUDIO:orig.mp3\n#BPM:999\n#GAP:1\n: 0 4 60 x\nE\n';
for (const meta of [
  { artist: 'New' }, { genre: '' }, { title: 'Renamed', tags: 'a,b' }, {},
]) {
  check(`merge ${JSON.stringify(meta)}`, mergeEditableUlt(mergeOrig, {
    meta, bpm: 120, gapMs: 33920, duet: false, phrases: parsed.phrases,
  }), rust({ op: 'mergeEditableUlt', txt: mergeOrig, meta, bpm: 120, gapMs: 33920, duet: false, phrases: parsed.phrases }));
}

// ---------- collections ----------

const NOW = 1_800_000_000_000;
const SONGS = [
  { id: '1', artist: 'Queen', title: 'Bohemian Rhapsody', year: '1975', genre: 'Rock', noteCount: 300, languages: [], language: 'English', tags: ['classic'], album: 'A Night at the Opera', bpm: 480, lengthMs: 354000 },
  { id: '2', artist: 'ABBA', title: 'Waterloo', year: '1974', genre: 'Pop', noteCount: 120, languages: [], language: 'English', tags: [], album: 'Waterloo', bpm: 100, lengthMs: 168000 },
  { id: '3', artist: 'Beyoncé', title: 'Halo', year: '2008', genre: 'R&B, Soul', noteCount: 800, languages: ['English', 'Spanish'], language: 'English', tags: ['soundtrack'], album: 'I Am... Sasha Fierce', bpm: 0, lengthMs: 260000 },
];
const CTX = {
  songs: SONGS,
  plays: new Map([['1', 3], ['3', 1]]),
  lastSungAt: new Map([['1', NOW - 3600_000]]),          // sung 1h ago → tonight
  votes: new Map([['2', 4]]),
  best: new Map([[songKey('Queen', 'Bohemian Rhapsody'), { score: 4500, player: 'Ben', date: 1 }],
                 [songKey('Beyoncé', 'Halo'), { score: 9000, player: 'Sam', date: 2 }]]),
  now: NOW,
};
const RS_CTX = {
  songs: SONGS,
  plays: Object.fromEntries(CTX.plays),
  lastSungAt: Object.fromEntries(CTX.lastSungAt),
  votes: Object.fromEntries(CTX.votes),
  best: Object.fromEntries(CTX.best),
  now: NOW,
};
const COLLECTIONS = [
  { kind: 'pack', entries: ['Queen : Bohemian Rhapsody', 'Missing : Song', 'ABBA : Waterloo'] },
  { kind: 'manual', songIds: ['1', 'ghost', '3'] },
  { kind: 'auto', rules: [{ field: 'decade', op: 'eq', value: '1970s' }] },
  { kind: 'auto', rules: [{ field: 'genre', op: 'ne', value: 'rock' }] },
  { kind: 'auto', match: 'any', rules: [{ field: 'artist', op: 'eq', value: 'abba' }, { field: 'decade', op: 'eq', value: '2000s' }] },
  { kind: 'auto', rules: [{ field: 'year', op: 'range', value: ['1970', '1990'] }] },
  { kind: 'auto', rules: [{ field: 'neverSung', op: 'eq', value: true }] },
  { kind: 'auto', rules: [{ field: 'sungTonight', op: 'eq', value: true }] },
  { kind: 'auto', rules: [{ field: 'plays', op: 'gte', value: 2 }] },
  { kind: 'auto', rules: [{ field: 'bestScore', op: 'gte', value: 5000 }] },
  { kind: 'auto', rules: [{ field: 'difficulty', op: 'gte', value: 3 }] },
  { kind: 'auto', rules: [{ field: 'artist', op: 'contains', value: 'bey' }] },
  { kind: 'auto', rules: [{ field: 'bpm', op: 'gte', value: 90 }] },
  { kind: 'auto', rules: [{ field: 'length', op: 'lte', value: 200 }] },
  { kind: 'auto', rules: [{ field: 'language', op: 'eq', value: 'spanish' }] },
  { kind: 'auto', rules: [{ field: 'tag', op: 'contains', value: 'sound' }] },
  { kind: 'auto', rules: [{ field: 'album', op: 'contains', value: 'opera' }] },
  { kind: 'auto', rules: [{ field: 'year', op: 'ne', value: '1974' }] }, // string want vs number val — strict
];
for (const [i, col] of COLLECTIONS.entries()) {
  const ts = evalCollection(col as never, CTX as never);
  check(`collection ${i} ${JSON.stringify(col.rules ?? col.kind)}`, { ids: [...ts.ids].sort(), matched: ts.matched },
    rust({ op: 'evalCollection', collection: col, ctx: RS_CTX }));
}

console.log(`\n${pass} identical, ${fail} differ`);
process.exit(fail ? 1 : 0);
