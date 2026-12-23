/**
 * gen-tony-bundle — pre-generate Tony Treble's deterministic lines as mp3s
 * under web/public/tony/, so deployments WITHOUT an ElevenLabs key still get
 * his real voice for the common lines (lobby, countdowns, surprises, UQ LIVE
 * beats). In keyless mode the client substitutes player names with
 * "Player N", so those name-variant lines are bundled too.
 *
 * How lines are chosen (scripts only — no hand-maintained list):
 *  - Arg-free quip families: sampled 80×; every observed line is bundled.
 *  - Arg-taking families: sampled under two different arg sets; only lines
 *    appearing under BOTH (i.e. arg-independent) are bundled. Lines that
 *    interpolate a name/score/title can never collide, so they're excluded.
 *  - Named families where the only dynamic slot is the player name:
 *    expanded for "Player 1"…"Player 4" — exactly what keyless mode
 *    substitutes at runtime (stageNarrator.substituteNames).
 *
 * Cache-key scheme mirrors server/index.ts: sha1(voiceId::settings::text).
 *
 * Usage:  npx tsx scripts/gen-tony-bundle.ts [--dry-run]
 * Key:    ELEVENLABS_API_KEY env, ./.env, or saved host settings.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TONY_QUIPS, TONY_LIVE_QUIPS, INTRO_VIDEO_LINES, type UqLiveVars } from '../web/src/stageNarrator';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'web', 'public', 'tony');

/* Must mirror server/index.ts — voice settings are part of the clip cache key. */
const TONY_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0.5,
  use_speaker_boost: true,
};
const DEFAULT_VOICE_ID = 'IKne3meq5aSn9XLyUdCD'; // Charlie (Australian) — server default
const PLAYERS = ['Player 1', 'Player 2', 'Player 3', 'Player 4'];

const DRY_RUN = process.argv.includes('--dry-run');
const VOICE_ID = process.env.TONY_VOICE_ID?.trim() || DEFAULT_VOICE_ID;

function norm(text: string): string {
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 400);
}
function clipHash(voiceId: string, text: string): string {
  return crypto.createHash('sha1')
    .update(`${voiceId}::${JSON.stringify(TONY_VOICE_SETTINGS)}::${norm(text)}`)
    .digest('hex');
}
function resolveKey(): string {
  if (process.env.ELEVENLABS_API_KEY?.trim()) return process.env.ELEVENLABS_API_KEY.trim();
  try {
    const envPath = path.join(ROOT, '.env');
    if (fs.existsSync(envPath)) {
      const m = /^ELEVENLABS_API_KEY\s*=\s*["']?([^"'\r\n#]+)["']?/m.exec(fs.readFileSync(envPath, 'utf8'));
      if (m?.[1]?.trim()) return m[1].trim();
    }
  } catch { /* ignore */ }
  for (const p of [
    path.join(ROOT, '.ultraqueue.json'),
    path.join(process.env.HOME ?? '', 'Library/Application Support/UltraStar Deluxe/.ultraqueue.json'),
  ]) {
    try {
      const d = JSON.parse(fs.readFileSync(p, 'utf8'));
      const k = d?.elevenLabs?.key;
      if (typeof k === 'string' && k.trim()) return k.trim();
    } catch { /* ignore */ }
  }
  return '';
}

/** Collect every distinct line a quip produces for one arg tuple. Families
 *  whose signature doesn't match the args just contribute nothing. */
function harvest(fn: (...a: never[]) => string, args: unknown[], n = 80): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < n; i++) {
    try {
      const line = norm((fn as (...a: unknown[]) => string)(...args));
      if (line) out.add(line);
    } catch { return out; }
  }
  return out;
}
/** Lines produced under ALL given arg tuples (arg-independent). */
function harvestShared(fn: (...a: never[]) => string, argTuples: unknown[][], n = 80): string[] {
  const sets = argTuples.map(a => harvest(fn, a, n));
  const [first, ...rest] = sets;
  return [...first].filter(l => rest.every(s => s.has(l)));
}

function collectLines(): string[] {
  const lines = new Set<string>();

  /* intro video VO — fixed slots */
  for (const l of INTRO_VIDEO_LINES) lines.add(norm(l.text));

  /* arg-free TONY_QUIPS families */
  const q = TONY_QUIPS as Record<string, (...a: never[]) => string>;
  for (const fam of ['lobbyWelcome', 'miniGameHub', 'blindBarsOn', 'blindBarsOff', 'crowdHype', 'finishLyricBlank', 'medleyStart']) {
    for (const l of harvest(q[fam], [])) lines.add(l);
  }

  /* lobbyIdle: count=0 pool, plus lines shared across every count */
  for (const l of harvest(q.lobbyIdle, [0])) lines.add(l);
  for (const l of harvestShared(q.lobbyIdle, [[0], [1], [4], [8]])) lines.add(l);
  // the count-variant line itself, for common lobby sizes
  for (const c of [1, 2, 3, 4, 5, 6]) {
    const shared = new Set(harvestShared(q.lobbyIdle, [[0], [1], [4], [8]]));
    for (const l of harvest(q.lobbyIdle, [c], 30)) if (!shared.has(l)) lines.add(l);
  }

  /* countdown — constant per n */
  for (const n of [3, 2, 1, 0]) for (const l of harvest(q.countdown, [n], 4)) lines.add(l);

  /* surprises — four fixed kinds, each a small pool */
  for (const k of ['golden-rush', 'lyrics-vanish', 'blind', 'speedup']) {
    for (const l of harvest(q.surprise, [k])) lines.add(l);
  }

  /* trivia question templates — fixed per (num, kind); cover early rounds */
  for (const num of [1, 2, 3, 4, 5, 6]) {
    for (const k of ['audio', 'cover', 'year']) for (const l of harvest(q.triviaQuestion, [num, k], 4)) lines.add(l);
  }
  for (const num of [1, 2, 3, 4]) {
    for (const k of ['video', 'spotle', 'cover', 'audio']) for (const l of harvest(q.triviaPrompt, [k, '', num])) lines.add(l);
  }

  /* award intro — fixed per totalSongs for common party sizes */
  for (const n of [2, 3, 4, 5, 6, 8, 10]) for (const l of harvest(q.awardIntro, [n])) lines.add(l);

  /* name-only families → Player 1..4 (what keyless mode substitutes) */
  for (const p of PLAYERS) {
    for (const l of harvest(q.playerReady, [p])) lines.add(l);
    for (const l of harvest(q.passTheMic, [p])) lines.add(l);
    for (const l of harvest(q.comeback, [p])) lines.add(l);
    for (const k of ['blind', 'speedup', 'hype']) for (const l of harvest(q.audienceTwist, [k, p])) lines.add(l);
  }

  /* arg-independent variants inside named TONY_QUIPS (rare, but free) */
  for (const fam of ['results', 'songIntro', 'triviaReveal', 'predictions', 'medleyNext', 'missionReveal', 'awardWinner', 'photoFinish', 'newRecord', 'queueUpNext', 'narratorPick', 'triviaChampion', 'triviaCloseMissSing']) {
    const fn = q[fam];
    if (typeof fn === 'function') {
      for (const l of harvestShared(fn, [
        ['Player 1', 'A', ['Player 1'], false, false],
        ['Player 9', 'B', ['Player 9'], false, false],
      ], 30)) lines.add(l);
    }
  }

  /* UQ LIVE — arg-free kinds verbatim; arg-independent via intersect;
     named-only kinds expanded for Player 1..4 */
  const live = TONY_LIVE_QUIPS as Record<string, (v: UqLiveVars) => string>;
  const v1: UqLiveVars = { name: 'Player 1', pts: 100, label: 'x', acc: 91, target: 80, answer: 'A', friend: 'Player 2', lost: 50 };
  const v2: UqLiveVars = { name: 'Player 9', pts: 9999, label: 'y', acc: 12, target: 95, answer: 'B', friend: 'Player 8', lost: 400 };
  const namedOnly = new Set(['spin-armed', 'landed-sing-off', 'landed-duel', 'landed-duet', 'landed-double', 'landed-steal', 'landed-bankrupt']);
  for (const [kind, fn] of Object.entries(live)) {
    for (const l of harvestShared(fn as (...a: never[]) => string, [[v1], [v2]])) lines.add(l);
    if (namedOnly.has(kind)) {
      for (const p of PLAYERS) for (const l of harvest(fn as (...a: never[]) => string, [{ ...v1, name: p }])) lines.add(l);
    }
  }
  // audience-hint static branch (no answer)
  for (const l of harvest(live['audience-hint'] as (...a: never[]) => string, [{ ...v1, answer: '' }])) lines.add(l);

  return [...lines].filter(Boolean).sort();
}

async function main() {
  const lines = collectLines();
  const chars = lines.reduce((n, l) => n + l.length, 0);
  console.log(`bundle: ${lines.length} lines, ${chars.toLocaleString()} chars, voice ${VOICE_ID}`);
  if (DRY_RUN) { for (const l of lines) console.log('  ·', l); return; }

  const key = resolveKey();
  if (!key) {
    console.error('✗ no ElevenLabs key — set ELEVENLABS_API_KEY, .env, or save one in Settings');
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  let made = 0, skipped = 0, failed = 0;
  for (const [i, text] of lines.entries()) {
    const file = path.join(OUT_DIR, `${clipHash(VOICE_ID, text)}.mp3`);
    if (fs.existsSync(file) && fs.statSync(file).size > 200) { skipped++; continue; }
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_turbo_v2_5', voice_settings: TONY_VOICE_SETTINGS }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!r?.ok) {
      failed++;
      console.warn(`  ✗ [${i + 1}/${lines.length}] ${r ? `HTTP ${r.status}` : 'network'} — ${text.slice(0, 60)}`);
      await new Promise(ok => setTimeout(ok, 1000));
      continue;
    }
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    made++;
    if (made % 10 === 0 || i === lines.length - 1) console.log(`  … ${i + 1}/${lines.length} (${made} new, ${skipped} cached)`);
    await new Promise(ok => setTimeout(ok, 350)); // free-plan friendly
  }
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ voiceId: VOICE_ID, generatedAt: new Date().toISOString(), lines: lines.map(t => ({ text: t, hash: clipHash(VOICE_ID, t) })) }, null, 2));
  console.log(`done — ${made} generated, ${skipped} already bundled, ${failed} failed`);
  if (failed) process.exit(2);
}

void main();
