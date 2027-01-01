/**
 * The Hit List — team music-guessing party game played over a collection.
 *
 * Pure logic module: answer normalisation/matching, per-round scoring,
 * buzzer fairness ordering, team helpers and round planning. The StageRoom
 * holds a serializable StageHitListState and calls into here — nothing in
 * this file touches sockets, files or the library.
 */

import { normText, normArtist, looseEq } from './collections.js';
import { artistGuessMatches } from './stage/util.js';

export type HitListRoundKind = 'five' | 'buzzer' | 'intros' | 'chart' | 'sing';

export const HITLIST_MIN_SONGS = 6;
/** Libraries below this get a scaled-down show (fewer rounds, shorter rundown). */
export const HITLIST_FULL_SONGS = 12;
/** Max calibrated-latency credit applied to a buzz (clamps cheating/bugs). */
export const HITLIST_MAX_LATENCY_MS = 300;
/** Lockout after a wrong buzz-in answer before the team may buzz again. */
export const HITLIST_WRONG_LOCKOUT_MS = 5000;
/** How long a buzzed-in team has to type before the buzz is forfeit. */
export const HITLIST_ANSWER_WINDOW_MS = 10_000;
/** Answer window for all-play rounds once the clip ends. */
export const HITLIST_TYPE_WINDOW_MS = 15_000;
/** Sing It Back: after the listen clip, the section replays while teams sing it back — this window covers the replay plus a settle tail. */
export const HITLIST_SING_WINDOW_MS = 20_000;
/** Bonus cap for a perfect sing-back (team's best member accuracy). */
export const HITLIST_SING_MAX_PTS = 600;

// ---------- answer matching ----------

/** Normalise a typed guess for title comparison: case, accents, punctuation,
 *  leading "the", feat. credits and bracketed suffixes all collapse away. */
export function normGuess(s: string): string {
  return normText(s)
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Does a typed guess match the song title? Accepts the full title or a
 *  distinctive leading phrase (players type "bohemian" for Bohemian Rhapsody). */
export function matchTitle(guess: string, title: string): boolean {
  const g = normGuess(guess);
  const want = normGuess(title);
  if (!g || !want) return false;
  if (g === want) return true;
  // A ≥40% leading-substring guess counts ("bohemian rhaps" etc.) — but not a
  // single generic word like "love" that hundreds of titles share. The reverse
  // also counts: the player typed the title plus a suffix ("…- Remastered").
  if (want.startsWith(g) && g.length >= Math.max(5, Math.floor(want.length * 0.4))) return true;
  // Guessing the title plus a *qualifier* suffix also counts ("…- Remastered"),
  // but a different full song ("Waterloo Sunset" for "Waterloo") must not.
  if (g.startsWith(want) && want.length >= 4) {
    const tail = g.slice(want.length).trim();
    if (/^(?:remaster(?:ed)?|remix|version|edit|live|deluxe|mono|stereo|acoustic|instrumental|karaoke|single|radio|extended|vip|mix|mixdown|dub|\d{2,4})[\w\s()\-]*$/i.test(tail)) return true;
  }
  if (looseEq(guess, title)) return true;
  return matchTitleFuzzy(guess, title);
}

export function matchArtist(guess: string, artist: string): boolean {
  return artistGuessMatches(guess, artist) || normGuess(guess) === normGuess(artist);
}

/** Damerau–Levenshtein edit distance (transpositions count as one edit —
 *  "hte" is a single typo from "the"). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + cost);
      }
    }
  }
  return d[m][n];
}

/** Typo tolerance scaled to length: roughly one wrong letter per five, never
 *  for very short titles (a 1-edit miss on "Ave Maria" is a different song). */
function typoTolerance(len: number): number {
  if (len < 9) return 0;
  if (len < 15) return 1;
  if (len < 25) return 2;
  return 3;
}

/** Alternate accepted forms of a title: the plain title, plus the parenthesised
 *  hook on its own when there is one — "(Theme From) New York, New York"-style
 *  songs are often known by the bracketed part, and vice versa the bracket is
 *  sometimes the famous bit ("(Sittin' On) The Dock of the Bay"). */
export function titleVariants(title: string): string[] {
  const out = new Set<string>();
  const plain = normGuess(title);
  if (plain) out.add(plain);
  const inner: string[] = [];
  for (const m of title.matchAll(/[([]([^)\]]+)[)\]]/g)) inner.push(m[1]);
  for (const part of inner) {
    const n = normGuess(part);
    // only when the bracket is substantial — skip "(live)", "(remaster)" style qualifiers
    if (n.length >= 8 && !/^(?:remaster|remix|live|edit|version|acoustic|deluxe|mono|stereo|single|radio|extended|instrumental|karaoke)/.test(n)) out.add(n);
  }
  // bracket-inner fused with the rest — "(Sittin' On) The Dock of the Bay" is
  // universally remembered as one continuous title
  const stripped = title.replace(/\s*[([][^)\]]*[)\]]/g, ' ');
  for (const part of inner) {
    const fused = normGuess(`${part} ${stripped}`);
    if (fused.length >= 8) out.add(fused);
    const fusedAfter = normGuess(`${stripped} ${part}`);
    if (fusedAfter.length >= 8) out.add(fusedAfter);
  }
  // title with bracketed sections removed entirely ("Song (Live)" → "Song") —
  // normGuess already strips these, so `plain` covers it.
  return [...out];
}

/** Typo-tolerant equality against any accepted variant. */
export function matchTitleFuzzy(guess: string, title: string): boolean {
  const g = normGuess(guess);
  if (!g) return false;
  for (const v of titleVariants(title)) {
    const tol = typoTolerance(v.length);
    if (tol > 0 && Math.abs(g.length - v.length) <= tol && editDistance(g, v) <= tol) return true;
    // also accept a leading-phrase typo: "bohemian rhapsody" typed "bohemian rapsody"
    // — same distinctive-length guard as the exact leading-phrase rule, so a
    // single generic word never qualifies
    const minLead = Math.max(5, Math.floor(v.length * 0.4));
    if (tol > 0 && g.length >= minLead && v.startsWith(g.slice(0, minLead))) {
      if (editDistance(g, v.slice(0, g.length)) <= tol) return true;
    }
  }
  return false;
}

/** Typed song+artist scoring: song point + artist point + both bonus. */
export function scoreAnswer(
  songGuess: string, artistGuess: string, title: string, artist: string,
): { song: boolean; artist: boolean; points: number } {
  const songOk = matchTitle(songGuess, title);
  const artistOk = matchArtist(artistGuess, artist);
  return { song: songOk, artist: artistOk, points: (songOk ? 400 : 0) + (artistOk ? 300 : 0) + (songOk && artistOk ? 300 : 0) };
}

// ---------- buzzer fairness ----------

export interface HitListBuzz { playerId: string; teamId: string; at: number }

/** Earliest adjusted buzz wins. `at` should already be latency-adjusted
 *  (server receipt − clamped calibrated offset) — see buzzAt(). */
export function buzzWinner(buzzes: HitListBuzz[]): HitListBuzz | null {
  let best: HitListBuzz | null = null;
  for (const b of buzzes) if (!best || b.at < best.at) best = b;
  return best;
}

export function buzzAt(serverNow: number, latencyMs: unknown): number {
  const lat = typeof latencyMs === 'number' && Number.isFinite(latencyMs)
    ? Math.max(0, Math.min(HITLIST_MAX_LATENCY_MS, latencyMs))
    : 0;
  return serverNow - lat;
}

// ---------- per-round scoring ----------

/** Points for a buzzer/intros answer — decays with how long the clip ran
 *  before the win. `elapsedMs` = clip time when the buzz landed. */
export function buzzerPoints(elapsedMs: number, clipMs: number, max = 1200, floor = 400): number {
  const frac = clipMs > 0 ? Math.max(0, Math.min(1, elapsedMs / clipMs)) : 0;
  return Math.round(max - (max - floor) * frac);
}

/** Chart Rundown: points collapse after the 5s grace window. */
export function chartPoints(elapsedMs: number): number {
  const over = Math.max(0, elapsedMs - 5000);
  return Math.max(100, Math.round(800 - over / 20)); // −50/s after grace
}

/** Sing It Back bonus — linear on the team's best member accuracy (0–100). */
export function singPoints(accuracyPct: number, max = HITLIST_SING_MAX_PTS): number {
  const acc = Number.isFinite(accuracyPct) ? Math.max(0, Math.min(100, accuracyPct)) : 0;
  return Math.round((acc / 100) * max);
}

// ---------- teams ----------

export interface HitListTeamSeed { id: string; name: string; color: string; playerIds: string[] }

export const HITLIST_TEAM_COLORS = ['#ec4899', '#f59e0b', '#22d3ee', '#a3e635'];

/** Fixed team shells players join in the lobby (2–4 teams by headcount). */
export function makeTeamShells(count: number): HitListTeamSeed[] {
  const NAMES = ['The Trebles', 'Golden Ears', 'Chart Toppers', 'One-Hit Wonders'];
  const n = Math.max(2, Math.min(4, Math.round(count)));
  return NAMES.slice(0, n).map((name, i) => ({
    id: `team-${i + 1}`, name, color: HITLIST_TEAM_COLORS[i], playerIds: [],
  }));
}

/** Solo mode — every playing seat is its own team. */
export function soloTeams(players: { id: string; name: string; color?: string }[]): HitListTeamSeed[] {
  return players.map((p, i) => ({
    id: `solo-${p.id}`, name: p.name, color: p.color ?? HITLIST_TEAM_COLORS[i % 4], playerIds: [p.id],
  }));
}

/** Pairs mode — pair players in join order (one phone = one pair). */
export function pairTeams(players: { id: string; name: string; color?: string }[]): HitListTeamSeed[] {
  const out: HitListTeamSeed[] = [];
  for (let i = 0; i < players.length; i += 2) {
    const chunk = players.slice(i, i + 2);
    out.push({
      id: `pair-${i / 2 + 1}`,
      name: chunk.map(p => p.name).join(' & '),
      color: HITLIST_TEAM_COLORS[(i / 2) % 4],
      playerIds: chunk.map(p => p.id),
    });
  }
  return out;
}

/** Build the team roster for a game: solo/pairs are automatic; 'teams' mode
 *  uses lobby picks, balancing unpicked players onto the smallest side. */
export function buildHitListTeams(
  mode: 'solo' | 'pairs' | 'teams',
  players: { id: string; name: string; color?: string }[],
  picks: Record<string, string> = {},
  names: Record<string, string> = {},
): HitListTeamSeed[] {
  if (mode === 'solo') return soloTeams(players);
  if (mode === 'pairs') return pairTeams(players);
  // Without explicit picks, pair players up — 4 players should make 2v2, not 4 solo teams.
  const shells = makeTeamShells(Math.min(4, Math.max(1, Math.ceil(players.length / 2))));
  for (const p of players) {
    const picked = shells.find(s => s.id === picks[p.id]);
    const t = picked ?? shells.reduce((a, b) => (a.playerIds.length <= b.playerIds.length ? a : b));
    t.playerIds.push(p.id);
  }
  const teams = shells.filter(s => s.playerIds.length > 0);
  // Default to the member names ("Ben & Sam") — custom lobby names win.
  const nameOf = (t: HitListTeamSeed) => names[t.id]?.trim() || t.playerIds.map(id => players.find(p => p.id === id)?.name ?? '').filter(Boolean).join(' & ') || t.name;
  for (const t of teams) t.name = nameOf(t);
  return teams;
}

// ---------- round planning ----------

export interface HitListRoundPlan { kind: HitListRoundKind; songId: string }

function shuffled<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Build the show order from a collection: 2× five-second, 2× buzzer,
 *  1× intros, 1× sing-it-back, then a Chart Rundown block over whatever's left (≤10). */
export function planRounds(songIds: string[], opts: { chart?: number } = {}, rng: () => number = Math.random): HitListRoundPlan[] {
  const pool = shuffled([...new Set(songIds)], rng);
  if (pool.length < HITLIST_MIN_SONGS) return [];
  const plan: HitListRoundPlan[] = [];
  const take = (kind: HitListRoundKind, n: number) => {
    for (let i = 0; i < n && pool.length; i++) plan.push({ kind, songId: pool.shift()! });
  };
  const size = pool.length;
  if (size >= HITLIST_FULL_SONGS) {
    // full show — the classic run
    take('five', 2);
    take('buzzer', 2);
    take('intros', 1);
    take('sing', 1);
    take('chart', Math.min(opts.chart ?? 8, pool.length));
  } else if (size >= 9) {
    // medium shelf — one of everything, chart gets what's left
    take('five', 1);
    take('buzzer', 1);
    take('intros', 1);
    take('sing', 1);
    take('chart', Math.min(opts.chart ?? 8, pool.length));
  } else {
    // small shelf — short show: buzzer + sing for drama, then the rundown
    take('buzzer', 1);
    take('five', 1);
    take('sing', 1);
    take('chart', Math.min(Math.max(2, size - 3), pool.length));
  }
  return plan;
}

/** Clip parameters per round kind — the TV reads these straight off the round. */
export function clipSpec(kind: HitListRoundKind, lengthMs: number): { fromSec: number; secs: number } {
  const len = lengthMs > 0 ? lengthMs / 1000 : 180;
  switch (kind) {
    case 'five':   return { fromSec: Math.min(50, len * 0.28), secs: 5 };
    case 'buzzer': return { fromSec: Math.min(50, len * 0.28), secs: 18 };
    case 'intros': return { fromSec: 0, secs: 15 };
    case 'chart':  return { fromSec: Math.min(50, len * 0.28), secs: 8 };
    // Sing It Back: the section doubles as listen clip AND sing-along replay —
    // 12s is roughly a chorus; skip the cold open so the lyric is already rolling.
    case 'sing':   return { fromSec: Math.min(60, len * 0.35), secs: 12 };
  }
}
