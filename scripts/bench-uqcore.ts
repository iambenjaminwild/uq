/** Benchmark harness: TS vs uq-core WASM on chart parse, Hit List matching,
 *  and collection evaluation over a generated 20,000-song library.
 *
 *  Usage:
 *    npx tsx scripts/bench-uqcore.ts
 *    npx tsx scripts/bench-uqcore.ts --songs 50000 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evalCollection, songKey, type Collection, type CollectionCtx } from '../server/collections.js';
import { matchArtist, matchTitle, normGuess, scoreAnswer } from '../server/hitlist.js';
import { parseUltToStructured } from '../server/importer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_JS = path.join(ROOT, 'web', 'public', 'wasm', 'uq_core.js');
const WASM_BG = path.join(ROOT, 'web', 'public', 'wasm', 'uq_core_bg.wasm');

const songsArgIdx = process.argv.indexOf('--songs');
const SONG_COUNT = songsArgIdx >= 0 ? Math.max(100, Number(process.argv[songsArgIdx + 1]) || 20_000) : 20_000;

interface WasmMod {
  default: (input?: BufferSource | { module_or_path: BufferSource }) => Promise<unknown>;
  parseUlt: (txt: string, durationS?: number) => unknown;
  normGuess: (s: string) => string;
  matchTitle: (g: string, t: string) => boolean;
  matchArtist: (g: string, a: string) => boolean;
  scoreAnswer: (sg: string, ag: string, t: string, a: string) => unknown;
  evalCollection: (col: unknown, ctx: unknown) => { ids: string[]; matched?: number };
  loadLibraryIndex?: (ctx: unknown) => number;
  evalIndexed?: (col: unknown) => { ids: string[]; matched?: number };
  clearLibraryIndex?: () => void;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function time(label: string, fn: () => void, warmup = 1, iters = 1): number {
  for (let i = 0; i < warmup; i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) fn();
  const ms = performance.now() - t0;
  console.log(`${label.padEnd(42)} ${ms.toFixed(2).padStart(9)} ms`);
  return ms;
}

const CHART = `#ARTIST:Round Trip\n#TITLE:Semantics Song\n#MP3:song.mp3\n#BPM:300.00\n#GAP:33920\n#YEAR:2020\n#GENRE:Pop\n#LANGUAGE:English\n` +
  Array.from({ length: 40 }, (_, p) =>
    `: ${p * 32} 4 60 Hel\n: ${p * 32 + 4} 4 62 ~lo\n* ${p * 32 + 8} 8 64 world\nF ${p * 32 + 16} 4 58 yeah\n- ${p * 32 + 24}\n`
  ).join('') + 'E\n';

const ARTISTS = ['Queen', 'ABBA', 'Oasis', 'Coldplay', 'Beyoncé', 'BTS', 'S Club 7', 'The Beatles', 'Blur', 'Radiohead'];
const GENRES = ['Pop', 'Rock', 'Britpop', 'R&B, Soul', 'Hip Hop/Rap', 'Dance', 'Soundtrack', 'Indie'];
const LANGS = ['English', 'Spanish', 'French', 'German', 'Japanese', 'Korean'];
const TAGS = ['classic', 'party', 'duet', 'soundtrack', 'disney', '90s'];

function makeLibrary(count: number) {
  const rnd = lcg(0xc0ffee);
  const now = 1_800_000_000_000;
  const songs = Array.from({ length: count }, (_, i) => {
    const artist = ARTISTS[Math.floor(rnd() * ARTISTS.length)];
    const title = `Track ${i} ${i % 5 === 0 ? '(Live)' : ''}`.trim();
    const year = String(1960 + Math.floor(rnd() * 65));
    const genre = GENRES[Math.floor(rnd() * GENRES.length)];
    const language = LANGS[Math.floor(rnd() * LANGS.length)];
    const duet = rnd() < 0.15;
    const bpm = 80 + Math.floor(rnd() * 110);
    const lengthMs = 140_000 + Math.floor(rnd() * 200_000);
    const noteCount = 120 + Math.floor(rnd() * 680);
    return {
      id: `song-${i}`,
      artist,
      title,
      year,
      genre,
      language,
      languages: [language],
      tags: rnd() < 0.35 ? [TAGS[Math.floor(rnd() * TAGS.length)]] : [],
      album: rnd() < 0.1 ? 'Greatest Movie Soundtrack' : `Album ${i % 100}`,
      duet,
      bpm,
      lengthMs,
      noteCount,
      modified: now - i * 1000,
    };
  });
  const plays = new Map<string, number>();
  const lastSungAt = new Map<string, number>();
  const votes = new Map<string, number>();
  const best = new Map<string, { score: number; player: string; date: number }>();
  for (let i = 0; i < count; i += 3) {
    plays.set(songs[i].id, 1 + (i % 5));
    if (i % 9 === 0) lastSungAt.set(songs[i].id, now - 3600_000);
    if (i % 15 === 0) votes.set(songs[i].id, 1 + (i % 4));
    if (i % 6 === 0) best.set(songKey(songs[i].artist, songs[i].title), { score: 4000 + (i % 6000), player: 'Ben', date: now });
  }
  const tsCtx = { songs, plays, lastSungAt, votes, best, now } as unknown as CollectionCtx;
  const rsCtx = {
    songs,
    plays: Object.fromEntries(plays),
    lastSungAt: Object.fromEntries(lastSungAt),
    votes: Object.fromEntries(votes),
    best: Object.fromEntries(best),
    now,
  };
  return { songs, tsCtx, rsCtx };
}

async function main() {
  const wasmBytes = fs.readFileSync(WASM_BG);
  const wasm = (await import(pathToFileURL(WASM_JS).href)) as WasmMod;
  const tLoad0 = performance.now();
  await wasm.default({ module_or_path: wasmBytes });
  const loadMs = performance.now() - tLoad0;

  console.log(`\n=== uq-core Benchmark (Node ${process.version}, ${SONG_COUNT.toLocaleString()} songs) ===`);
  console.log(`WASM init: ${loadMs.toFixed(2)} ms (${(wasmBytes.length / 1024).toFixed(0)} KB raw)\n`);

  const results: { task: string; tsMs: number; wasmMs: number }[] = [];

  // 1. Chart parse (40-phrase chart × 500)
  const tsParse = time('TS   parseUlt (40-phrase ×500)', () => { parseUltToStructured(CHART); }, 5, 500);
  const rsParse = time('WASM parseUlt (40-phrase ×500)', () => { wasm.parseUlt(CHART); }, 5, 500);
  results.push({ task: 'parseUlt (40-phrase ×500)', tsMs: tsParse, wasmMs: rsParse });

  // 2. Hit List matching
  const tsNorm = time('TS   normGuess ×10k', () => { normGuess('Bohemian Rhapsody (Remastered 2011)'); }, 50, 10_000);
  const rsNorm = time('WASM normGuess ×10k', () => { wasm.normGuess('Bohemian Rhapsody (Remastered 2011)'); }, 50, 10_000);
  results.push({ task: 'normGuess ×10,000', tsMs: tsNorm, wasmMs: rsNorm });

  const tsMatch = time('TS   matchTitle ×10k', () => { matchTitle('bohemian rhapsody', 'Bohemian Rhapsody (Remastered)'); }, 50, 10_000);
  const rsMatch = time('WASM matchTitle ×10k', () => { wasm.matchTitle('bohemian rhapsody', 'Bohemian Rhapsody (Remastered)'); }, 50, 10_000);
  results.push({ task: 'matchTitle ×10,000', tsMs: tsMatch, wasmMs: rsMatch });

  const tsArtist = time('TS   matchArtist ×10k', () => { matchArtist('guns n roses', "Guns N' Roses feat. Slash"); }, 50, 10_000);
  const rsArtist = time('WASM matchArtist ×10k', () => { wasm.matchArtist('guns n roses', "Guns N' Roses feat. Slash"); }, 50, 10_000);
  results.push({ task: 'matchArtist ×10,000', tsMs: tsArtist, wasmMs: rsArtist });

  const tsScore = time('TS   scoreAnswer ×10k', () => { scoreAnswer('Waterloo', 'ABBA', 'Waterloo (Live)', 'ABBA'); }, 50, 10_000);
  const rsScore = time('WASM scoreAnswer ×10k', () => { wasm.scoreAnswer('Waterloo', 'ABBA', 'Waterloo (Live)', 'ABBA'); }, 50, 10_000);
  results.push({ task: 'scoreAnswer ×10,000', tsMs: tsScore, wasmMs: rsScore });

  // 3. Collection evaluation on 20k-song library
  console.log(`\nGenerating ${SONG_COUNT.toLocaleString()}-song library…`);
  const { tsCtx, rsCtx } = makeLibrary(SONG_COUNT);
  const autoCol: Collection = {
    id: 'bench:auto',
    name: '90s Rock & Pop',
    kind: 'auto',
    match: 'all',
    rules: [
      { field: 'decade', op: 'eq', value: '1990s' },
      { field: 'bpm', op: 'gte', value: 110 },
    ],
  };
  const packCol: Collection = {
    id: 'bench:pack',
    name: 'Pack Bench',
    kind: 'pack',
    entries: Array.from({ length: 200 }, (_, i) => `${ARTISTS[i % ARTISTS.length]} : Track ${i * 10}`),
  };
  const manualCol: Collection = {
    id: 'bench:manual',
    name: 'Manual Bench',
    kind: 'manual',
    songIds: Array.from({ length: 500 }, (_, i) => `song-${i * 7}`),
  };

  const tsAuto = time(`TS   evalCollection auto (${SONG_COUNT} songs)`, () => { evalCollection(autoCol, tsCtx); }, 1, 1);
  const rsAuto = time(`WASM evalCollection auto (${SONG_COUNT} songs)`, () => { wasm.evalCollection(autoCol, rsCtx); }, 1, 1);
  results.push({ task: `evalCollection auto (${SONG_COUNT.toLocaleString()})`, tsMs: tsAuto, wasmMs: rsAuto });

  const tsPack = time(`TS   evalCollection pack (${SONG_COUNT} songs)`, () => { evalCollection(packCol, tsCtx); }, 1, 1);
  const rsPack = time(`WASM evalCollection pack (${SONG_COUNT} songs)`, () => { wasm.evalCollection(packCol, rsCtx); }, 1, 1);
  results.push({ task: `evalCollection pack (${SONG_COUNT.toLocaleString()})`, tsMs: tsPack, wasmMs: rsPack });

  const tsManual = time(`TS   evalCollection manual (${SONG_COUNT} songs)`, () => { evalCollection(manualCol, tsCtx); }, 1, 1);
  const rsManual = time(`WASM evalCollection manual (${SONG_COUNT} songs)`, () => { wasm.evalCollection(manualCol, rsCtx); }, 1, 1);
  results.push({ task: `evalCollection manual (${SONG_COUNT.toLocaleString()})`, tsMs: tsManual, wasmMs: rsManual });

  console.log('\n| Task | TS (ms) | WASM (ms) | Ratio (WASM/TS) | Faster |');
  console.log('|---|---:|---:|---:|---|');
  for (const r of results) {
    const ratio = r.wasmMs / Math.max(0.001, r.tsMs);
    const faster = r.wasmMs < r.tsMs ? `WASM (${(r.tsMs / Math.max(0.001, r.wasmMs)).toFixed(2)}×)` : `TS (${ratio.toFixed(2)}×)`;
    console.log(`| ${r.task} | ${r.tsMs.toFixed(2)} | ${r.wasmMs.toFixed(2)} | ${ratio.toFixed(2)}× | ${faster} |`);
  }

  if (wasm.loadLibraryIndex && wasm.evalIndexed) {
    const anyCol: Collection = {
      id: 'bench:any',
      name: '80s or Duet',
      kind: 'auto',
      match: 'any',
      rules: [
        { field: 'decade', op: 'eq', value: '1980s' },
        { field: 'duet', op: 'eq', value: true },
      ],
    };
    const tIdx0 = performance.now();
    const indexedCount = wasm.loadLibraryIndex(rsCtx);
    const idxBuildMs = performance.now() - tIdx0;
    console.log(`\n=== WASM Inverted LibraryIndex (${indexedCount.toLocaleString()} songs, build: ${idxBuildMs.toFixed(2)} ms) ===`);
    console.log('| Collection Eval | TS (ms) | WASM Indexed (ms) | Hits | Parity | Faster |');
    console.log('|---|---:|---:|---:|---|---|');
    const ITERS = 20;
    for (const [label, col] of [
      ['auto (decade=1990s ∧ bpm>=110)', autoCol],
      ['pack (200 entries)', packCol],
      ['manual (500 IDs)', manualCol],
      ['any-idx (decade=1980s ∨ duet)', anyCol],
    ] as [string, Collection][]) {
      const tsWarm = evalCollection(col, tsCtx);
      const rsWarm = wasm.evalIndexed(col);
      const rsIds = new Set(rsWarm.ids);
      const ok = tsWarm.ids.size === rsIds.size && [...tsWarm.ids].every((id) => rsIds.has(id));
      const tTs = performance.now();
      for (let i = 0; i < ITERS; i++) evalCollection(col, tsCtx);
      const tsMs = (performance.now() - tTs) / ITERS;
      const tRs = performance.now();
      for (let i = 0; i < ITERS; i++) wasm.evalIndexed(col);
      const rsMs = (performance.now() - tRs) / ITERS;
      const faster = rsMs < tsMs ? `WASM (${(tsMs / Math.max(0.001, rsMs)).toFixed(2)}×)` : `TS (${(rsMs / Math.max(0.001, tsMs)).toFixed(2)}×)`;
      console.log(`| ${label} | ${tsMs.toFixed(2)} | ${rsMs.toFixed(2)} | ${rsWarm.ids.length} | ${ok ? 'match' : 'DIFF'} | ${faster} |`);
    }
    wasm.clearLibraryIndex?.();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
