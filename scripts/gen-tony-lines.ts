/**
 * Pre-generate Tony Treble voice lines into web/public/tony/.
 *
 * Bundled clips use the SAME sha1 filename the server's TTS cache uses
 * (`voiceId::voiceSettings::text`), so the narrator route can serve them with
 * zero lookup logic — and an existing ~/.ultraqueue-tts-cache can be imported
 * 1:1 (`--import <cacheDir>`).
 *
 * Only keyless-safe lines are generated: fixed lines, plus quips whose only
 * variable is a player name — rendered as "Player 1".."Player 8" so no-key
 * hosts still hear Tony announce people without saying real names.
 *
 * Usage:
 *   ELEVENLABS_API_KEY=... npx tsx scripts/gen-tony-lines.ts           # generate
 *   npx tsx scripts/gen-tony-lines.ts --list                         # just list texts
 *   npx tsx scripts/gen-tony-lines.ts --import <dir>                 # copy an existing cache
 *   npx tsx scripts/gen-tony-lines.ts --players 4                    # cap "Player N" at 4
 *   npx tsx scripts/gen-tony-lines.ts --voice <id>                   # different ElevenLabs voice
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { INTRO_VIDEO_LINES, TONY_LIVE_QUIPS, TONY_QUIPS } from '../web/src/stageNarrator';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'web', 'public', 'tony');
// keep in sync with server/index.ts TONY_VOICE_SETTINGS + default voice
const VOICE_SETTINGS = { stability: 0.5, similarity_boost: 0.75, style: 0.5, use_speaker_boost: true };
const DEFAULT_VOICE = 'IKne3meq5aSn9XLyUdCD'; // Charlie (Australian)

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const MAX_PLAYERS = Math.max(1, Math.min(12, Number(opt('players', '8'))));
const VOICE_ID = opt('voice', DEFAULT_VOICE);
const NAMES = Array.from({ length: MAX_PLAYERS }, (_, i) => `Player ${i + 1}`);

const hashFor = (text: string) =>
  crypto.createHash('sha1')
    .update(`${VOICE_ID}::${JSON.stringify(VOICE_SETTINGS)}::${text.replace(/\s+/g, ' ').trim()}`)
    .digest('hex');

/** Call a pickFresh quip until every pool variant has been seen. */
function collect(fn: () => string | null | undefined): string[] {
  const out = new Set<string>();
  let stale = 0;
  for (let i = 0; i < 120 && stale < 30; i++) {
    const t = fn()?.trim();
    if (!t || t.includes('undefined')) { stale++; continue; }
    if (out.has(t)) stale++;
    else { out.add(t); stale = 0; }
  }
  return [...out];
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

// UQ LIVE keys whose only variable slot is a name (name/friend get Player-N
// treatment); everything with pts/answer/acc/etc. stays dynamic and unbundled.
const LIVE_NAME_ONLY = [
  'spin-armed', 'landed-sing-off', 'landed-duel', 'landed-duet', 'landed-double',
  'landed-bankrupt', 'landed-steal', 'buzz', 'lifeline-fifty', 'lifeline-audience',
  'finale-intro',
];
const LIVE_STATIC = [
  'welcome', 'podiums', 'landed-trivia', 'landed-minigame', 'landed-quickfire',
  'landed-tony', 'landed-jackpot', 'landed-mystery', 'quickfire-start', 'fallback-sing',
];

const catalog: { id: string; texts: () => string[] }[] = [
  { id: 'intro-video', texts: () => INTRO_VIDEO_LINES.map(l => l.text) },
  { id: 'lobby-welcome', texts: () => collect(() => TONY_QUIPS.lobbyWelcome()) },
  { id: 'lobby-idle-empty', texts: () => collect(() => TONY_QUIPS.lobbyIdle(0)) },
  { id: 'lobby-idle-n', texts: () => range(8).flatMap(c => collect(() => TONY_QUIPS.lobbyIdle(c))) },
  { id: 'player-ready', texts: () => NAMES.flatMap(n => collect(() => TONY_QUIPS.playerReady(n))) },
  { id: 'countdown', texts: () => [3, 2, 1, 0].map(n => TONY_QUIPS.countdown(n)) },
  { id: 'minigame-hub', texts: () => collect(() => TONY_QUIPS.miniGameHub()) },
  {
    id: 'trivia-question',
    texts: () => range(5).flatMap(n =>
      (['audio', 'cover', 'year'] as const).flatMap(k => collect(() => TONY_QUIPS.triviaQuestion(n, k)))),
  },
  {
    id: 'trivia-prompt',
    texts: () => (['video', 'spotle', 'cover', 'audio'] as const).flatMap(k =>
      range(5).flatMap(n => collect(() => TONY_QUIPS.triviaPrompt(k, '', n)))),
  },
  { id: 'pass-mic', texts: () => NAMES.flatMap(n => collect(() => TONY_QUIPS.passTheMic(n))) },
  { id: 'blind-bars', texts: () => [...collect(() => TONY_QUIPS.blindBarsOn()), ...collect(() => TONY_QUIPS.blindBarsOff())] },
  { id: 'award-intro', texts: () => range(12).flatMap(t => collect(() => TONY_QUIPS.awardIntro(t))) },
  {
    id: 'audience-twist',
    texts: () => NAMES.flatMap(n =>
      (['blind', 'speedup', 'hype'] as const).flatMap(k => collect(() => TONY_QUIPS.audienceTwist(k, n)))),
  },
  {
    id: 'surprise',
    texts: () => (['golden-rush', 'lyrics-vanish', 'blind', 'speedup'] as const)
      .flatMap(k => collect(() => TONY_QUIPS.surprise(k))),
  },
  { id: 'crowd-hype', texts: () => collect(() => TONY_QUIPS.crowdHype()) },
  { id: 'comeback', texts: () => NAMES.flatMap(n => collect(() => TONY_QUIPS.comeback(n))) },
  { id: 'finish-lyric', texts: () => collect(() => TONY_QUIPS.finishLyricBlank()) },
  { id: 'medley', texts: () => collect(() => TONY_QUIPS.medleyStart()) },
  { id: 'uql-static', texts: () => LIVE_STATIC.flatMap(k => collect(() => TONY_LIVE_QUIPS[k]?.({ name: 'Player 1' }))) },
  {
    id: 'uql-names',
    texts: () => LIVE_NAME_ONLY.flatMap(k =>
      NAMES.flatMap(n => collect(() => TONY_LIVE_QUIPS[k]?.({ name: n })))),
  },
];

async function tts(text: string, apiKey: string): Promise<Buffer | null> {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}?output_format=mp3_44100_128`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_turbo_v2_5', voice_settings: VOICE_SETTINGS }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (r?.ok) {
      const buf = Buffer.from(await r.arrayBuffer());
      return buf.length >= 200 ? buf : null;
    }
    if (r && [400, 401, 403, 404].includes(r.status)) {
      console.error(`  ElevenLabs ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return null;
    }
    await new Promise(ok => setTimeout(ok, 1200 * (attempt + 1)));
  }
  return null;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (flag('import')) {
    const src = opt('import', '');
    if (!src || !fs.existsSync(src)) { console.error('--import needs a directory'); process.exit(1); }
    let n = 0;
    for (const f of fs.readdirSync(src)) {
      if (!/^[0-9a-f]{40}\.mp3$/.test(f)) continue;
      fs.copyFileSync(path.join(src, f), path.join(OUT_DIR, f));
      n++;
    }
    console.log(`imported ${n} cached clips into ${OUT_DIR}`);
    return;
  }

  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  const manifest: Record<string, string> = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};

  const texts = [...new Set(catalog.flatMap(c => c.texts()))];
  console.log(`${texts.length} lines (voice ${VOICE_ID}, up to ${MAX_PLAYERS} players)`);
  if (flag('list')) { texts.forEach(t => console.log(' •', t)); return; }

  const apiKey = process.env.ELEVENLABS_API_KEY ?? opt('key', '');
  if (!apiKey) { console.error('Set ELEVENLABS_API_KEY (or --key) to generate clips.'); process.exit(1); }

  let done = 0, skipped = 0, failed = 0;
  for (const text of texts) {
    const file = path.join(OUT_DIR, `${hashFor(text)}.mp3`);
    if (fs.existsSync(file) && fs.statSync(file).size > 200) { skipped++; manifest[hashFor(text)] = text; continue; }
    const buf = await tts(text, apiKey);
    if (buf) {
      fs.writeFileSync(file, buf);
      manifest[hashFor(text)] = text;
      done++;
      if (done % 10 === 0) console.log(`  ${done} generated, ${skipped} existing…`);
      await new Promise(ok => setTimeout(ok, 150));
    } else {
      failed++;
      console.warn(`  FAILED: ${text.slice(0, 80)}`);
    }
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const bytes = fs.readdirSync(OUT_DIR).filter(f => f.endsWith('.mp3'))
    .reduce((s, f) => s + fs.statSync(path.join(OUT_DIR, f)).size, 0);
  console.log(`done: ${done} generated, ${skipped} already cached, ${failed} failed — ${(bytes / 1e6).toFixed(1)}MB in ${OUT_DIR}`);
}

main().catch(e => { console.error(e); process.exit(1); });
