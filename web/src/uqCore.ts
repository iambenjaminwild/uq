/** uq-core WASM bridge — opt-in via ?core=wasm.
 *
 *  crates/uq-core mirrors the TypeScript domain logic (UltraStar chart
 *  parse/serialise, Hit List matching, collection rules, scoring). The wasm
 *  build lives in web/public/wasm (built by scripts/build-wasm.mjs) and is
 *  loaded lazily so it never ships in the default bundle.
 *
 *  Add &bench to the URL (?core=wasm&bench) to log TS-vs-wasm parse and
 *  match timings to the console. */
import type { ChartPhrase } from './api';

export interface UqCoreWasm {
  parseUlt(txt: string, duration_s?: number): {
    bpm: number; gapMs: number; duet: boolean; duetP1: string; duetP2: string;
    headers: Record<string, string>;
    phrases: { id: string; part: 1 | 2 | 'both'; notes: {
      start: number; duration: number; pitch: number;
      type: ':' | '*' | 'F'; text: string;
    }[] }[];
  };
  matchTitle(guess: string, title: string): boolean;
  matchArtist(guess: string, artist: string): boolean;
  scoreAnswer(sg: string, ag: string, title: string, artist: string): { song: boolean; artist: boolean; points: number };
  normText(s: string): string;
  normGuess(s: string): string;
  buzzerPoints(elapsedMs: number, clipMs: number, max: number, floor: number): number;
  chartPoints(elapsedMs: number): number;
  evalCollection(col: unknown, ctx: unknown): { ids: string[]; matched?: number };
}

let wasm: UqCoreWasm | null = null;
let loading: Promise<UqCoreWasm | null> | null = null;

/** ?core=wasm (or core=rust) in the URL opts into the WASM core. */
export const wasmCoreWanted = () => {
  try {
    const c = new URLSearchParams(window.location.search).get('core');
    return c === 'wasm' || c === 'rust';
  } catch { return false; }
};

/** Lazily load the wasm module — no-op unless the flag is set or already
 *  loaded. Safe to call early; callers that need sync access use
 *  uqCoreWasm() afterwards. */
export function initUqCore(): Promise<UqCoreWasm | null> {
  if (wasm) return Promise.resolve(wasm);
  if (loading) return loading;
  if (!wasmCoreWanted()) return Promise.resolve(null);
  loading = (async () => {
    try {
      const t0 = performance.now();
      // variable specifier so Vite leaves this URL import alone (public asset)
      const spec = '/wasm/uq_core.js';
      const mod = await import(/* @vite-ignore */ spec);
      await mod.default(); // fetches uq_core_bg.wasm relative to the glue URL
      wasm = mod as UqCoreWasm;
      console.info(`[uq-core] wasm ready in ${(performance.now() - t0).toFixed(0)}ms`);
      return wasm;
    } catch (e) {
      console.warn('[uq-core] wasm load failed, falling back to TS', e);
      return null;
    }
  })();
  return loading;
}

/** The loaded wasm core (null until initUqCore resolves / flag off). */
export const uqCoreWasm = () => wasm;

/** Parse a .ult/.txt via the wasm core when it's loaded, else null so the
 *  caller can use the TS implementation. */
export function parseUltWasm(txt: string, durationS?: number) {
  if (!wasm) return null;
  const p = wasm.parseUlt(txt, durationS);
  const phrases: ChartPhrase[] = p.phrases.map(ph => ({
    id: ph.id, part: ph.part,
    notes: ph.notes.map(n => ({ type: n.type, start: n.start, duration: n.duration, pitch: n.pitch, text: n.text })),
  }));
  return { bpm: p.bpm, gapMs: p.gapMs, duet: p.duet, duetP1: p.duetP1, duetP2: p.duetP2, phrases };
}

/** ?bench alongside ?core=wasm: times TS vs wasm on parse + matching and
 *  prints a table to the console. Runs once after init. */
export async function benchCore(tsParseUlt: (txt: string, d?: number) => unknown): Promise<void> {
  if (!wasm) return;
  // ~500-note generated chart for a stable workload
  const notes: string[] = [];
  let beat = 0;
  for (let i = 0; i < 500; i++) {
    const type = i % 17 === 0 ? '*' : i % 23 === 0 ? 'F' : ':';
    notes.push(`${type} ${beat} ${2 + (i % 5)} ${48 + (i % 24)} word${i}`);
    beat += 4 + (i % 6);
    if (i % 12 === 11) notes.push(`- ${beat + 2}`);
  }
  const txt = `#ARTIST:Bench\n#TITLE:Chart\n#MP3:x.mp3\n#BPM:480\n#GAP:1000\n${notes.join('\n')}\nE\n`;

  const time = (label: string, n: number, fn: () => void) => {
    fn(); // warm
    const t0 = performance.now();
    for (let i = 0; i < n; i++) fn();
    const ms = (performance.now() - t0) / n;
    return [label, `${ms.toFixed(3)}ms/op`];
  };
  const rows = [
    time('ts  parseUlt ×100', 100, () => { tsParseUlt(txt); }),
    time('wasm parseUlt ×100', 100, () => { wasm!.parseUlt(txt); }),
    time('ts  normGuess ×10k', 10000, () => { tsNormGuess('Bohemian Rhapsody (Remastered)'); }),
    time('wasm normGuess ×10k', 10000, () => { wasm!.normGuess('Bohemian Rhapsody (Remastered)'); }),
  ];
  console.table(rows.map(([k, v]) => ({ impl: k, time: v })));
}

// Tiny TS normGuess twin for the bench (server/hitlist.ts normGuess semantics).
function tsNormGuess(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/, ' ')
    .replace(/[^a-z0-9 ]/g, '').replace(/^the\s+/, '')
    .replace(/\s+/g, ' ').trim();
}
