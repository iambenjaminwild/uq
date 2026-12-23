#!/usr/bin/env node
/** Backfill missing song covers into the local library — nothing is uploaded,
 *  files land as cover.jpg inside each song folder and #COVER is set.
 *
 *  node scripts/backfill-covers.mjs --songs /path/to/library [--limit N] [--dry]
 *
 *  Lookup order per song:
 *    1. Cover Art Archive by MusicBrainz release id (from the song's
 *       #MUSICBRAINZ tag — musicbrainz.org/release/<id>), front-500.
 *    2. iTunes Search API on artist+title — artworkUrl100 rewritten to
 *       600x600bb.jpg, with a graceful fallback to the 100px art.
 *
 *  Rate-limited (1 req / 1.1s per service) so CAA/iTunes stay friendly.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const SONGS = opt('songs', process.env.UQ_LIBRARY_DIRS?.split(':')[0]);
const LIMIT = parseInt(opt('limit', '0'), 10) || Infinity;
const DRY = args.includes('--dry');
if (!SONGS) { console.error('usage: backfill-covers.mjs --songs /path/to/library [--limit N] [--dry]'); process.exit(1); }

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const UA = { 'User-Agent': 'uq-cover-backfill/1.0 (local library tool)' };
const j = async (url) => (await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) })).json();
const buf = async (url) => {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!r.ok) return null;
  const b = Buffer.from(await r.arrayBuffer());
  return b.length > 2000 ? b : null;
};

/* ---------- scan the library for coverless songs ---------- */
const readTags = (ultPath) => {
  const tags = {};
  for (const line of fs.readFileSync(ultPath, 'utf8').split(/\r?\n/)) {
    if (line.startsWith(':') || line === 'E') break;
    const m = /^#([^:]+):(.*)$/.exec(line);
    if (m) tags[m[1].trim().toUpperCase()] = m[2].trim();
  }
  return tags;
};

const songs = [];
for (const dir of fs.readdirSync(SONGS)) {
  const d = path.join(SONGS, dir);
  if (!fs.statSync(d).isDirectory()) continue;
  const ult = fs.readdirSync(d).find(f => /\.(ult|txt)$/i.test(f));
  if (!ult) continue;
  const ultPath = path.join(d, ult);
  const tags = readTags(ultPath);
  const hasCover = tags.COVER && fs.existsSync(path.join(d, tags.COVER));
  if (!hasCover) songs.push({ dir: d, ultPath, tags });
}
console.log(`${songs.length} songs without covers in ${SONGS}`);

/* ---------- #COVER tag writer (mirrors server/ult.ts updateUltTags) ---------- */
const setCoverTag = (ultPath) => {
  const text = fs.readFileSync(ultPath, 'utf8');
  const lines = text.split(/\r?\n/);
  const out = [];
  let wrote = false;
  for (const line of lines) {
    if (/^#COVER:/i.test(line)) {           // replace any existing (stale) tag
      if (!wrote) { out.push('#COVER:cover.jpg'); wrote = true; }
      continue;
    }
    if (!wrote && (line.startsWith(':') || line === 'E')) { // headers end → insert
      out.push('#COVER:cover.jpg'); wrote = true;
    }
    out.push(line);
  }
  if (!wrote) out.push('#COVER:cover.jpg');
  fs.writeFileSync(ultPath, out.join('\n'));
};

const mbId = (tags) => {
  const m = /musicbrainz\.org\/release\/([0-9a-f-]{36})/i.exec(tags.MUSICBRAINZ ?? '');
  return m?.[1] ?? null;
};

let done = 0, hits = { caa: 0, itunes: 0, none: 0 };
for (const s of songs.slice(0, LIMIT === Infinity ? undefined : LIMIT)) {
  const name = `${s.tags.ARTIST ?? '?'} — ${s.tags.TITLE ?? '?'}`;
  let img = null, via = null;

  const rel = mbId(s.tags);
  if (rel) {
    for (const size of ['front-500', 'front-250']) {
      img = await buf(`https://coverartarchive.org/release/${rel}/${size}`);
      if (img) { via = 'caa'; break; }
      await sleep(1100);
    }
    await sleep(1100);
  }

  if (!img && s.tags.ARTIST && s.tags.TITLE) {
    try {
      const q = encodeURIComponent(`${s.tags.ARTIST} ${s.tags.TITLE}`);
      const d = await j(`https://itunes.apple.com/search?term=${q}&entity=song&limit=5&media=music`);
      const art = (d.results ?? []).find(r => r.artworkUrl100)?.artworkUrl100;
      if (art) {
        img = await buf(art.replace('100x100bb.jpg', '600x600bb.jpg'))
          ?? await buf(art);
        if (img) via = 'itunes';
      }
    } catch { /* offline / hiccup — skip */ }
    await sleep(1100);
  }

  if (img) {
    if (!DRY) {
      fs.writeFileSync(path.join(s.dir, 'cover.jpg'), img);
      setCoverTag(s.ultPath); // writes or replaces the tag to point at cover.jpg
    }
    hits[via]++;
    console.log(`✓ ${name}  ← ${via}${DRY ? ' (dry)' : ''}`);
  } else {
    hits.none++;
    console.log(`· ${name}  (no art found)`);
  }
  done++;
}
console.log(`done: ${done} checked — caa ${hits.caa}, itunes ${hits.itunes}, none ${hits.none}${DRY ? ' (dry run)' : ''}`);
