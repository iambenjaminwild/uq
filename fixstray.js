// Move stray #TAG lines that sit below the note section up into the header,
// so USDX (which stops parsing tags at the first note line) sees them.
// Runs inside the usdx-companion container; songs at /music/ultrastar/songs.
const fs = require('fs');
const path = require('path');

const ROOT = '/music/ultrastar/songs';
const TAG = /^#([A-Za-z][A-Za-z0-9 _-]{0,30}):/;

function decode(buf) {
  if (buf[0] === 0xFF && buf[1] === 0xFE) return { enc: 'utf16le', text: buf.slice(2).toString('utf16le') };
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return { enc: 'utf8bom', text: buf.slice(3).toString('utf8') };
  return { enc: 'utf8', text: buf.toString('utf8') };
}
function encode(d) {
  if (d.enc === 'utf16le') return Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(d.text, 'utf16le')]);
  if (d.enc === 'utf8bom') return Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(d.text, 'utf8')]);
  return Buffer.from(d.text, 'utf8');
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.txt$/i.test(e.name)) yield p;
  }
}

let fixed = 0, clean = 0, skipped = 0;
const moved = {};

for (const txt of walk(ROOT)) {
  let d;
  try { d = decode(fs.readFileSync(txt)); } catch { skipped++; continue; }
  const lines = d.text.split(/\r?\n/);
  const isSong = lines.slice(0, 80).some(l => /^#(TITLE|ARTIST):/i.test(l));
  if (!isSong) { skipped++; continue; }

  const noteStart = lines.findIndex(l => l.startsWith(':'));
  if (noteStart === -1) { clean++; continue; }

  // keys already declared above the note section
  const headKeys = new Set();
  for (let i = 0; i < noteStart; i++) {
    const m = TAG.exec(lines[i]);
    if (m) headKeys.add(m[1].toUpperCase());
  }

  // stray #TAG lines at/after noteStart whose key isn't in the header
  const strays = [];
  const keep = [];
  for (let i = noteStart; i < lines.length; i++) {
    const m = TAG.exec(lines[i]);
    if (m && !headKeys.has(m[1].toUpperCase())) {
      strays.push({ idx: i, key: m[1].toUpperCase(), line: lines[i] });
      headKeys.add(m[1].toUpperCase()); // first stray wins
    } else keep.push(i);
  }
  if (!strays.length) { clean++; continue; }

  // remove stray lines; insert right after the last #TAG line before the
  // notes so they sit as high in the header as possible
  const straySet = new Set(strays.map(s => s.idx));
  const body = lines.filter((_, i) => !straySet.has(i));
  const noteIdx = body.findIndex(l => l.startsWith(':'));
  let lastTag = -1;
  const scanTo = noteIdx === -1 ? body.length : noteIdx;
  for (let i = 0; i < scanTo; i++) if (/^#/.test(body[i])) lastTag = i;
  body.splice(lastTag + 1, 0, ...strays.map(s => s.line));

  const eol = d.text.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(txt, encode({ enc: d.enc, text: body.join(eol) }));
  fixed++;
  for (const s of strays) moved[s.key] = (moved[s.key] || 0) + 1;
}

console.log(JSON.stringify({ fixed, clean, skipped, moved }, null, 2));
