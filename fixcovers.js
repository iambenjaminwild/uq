// One-off: ensure every song .txt has a #COVER tag pointing at a real image.
// Runs inside the usdx-companion container; songs at /music/ultrastar/songs.
const fs = require('fs');
const path = require('path');

const ROOT = '/music/ultrastar/songs';
const IMG = /\.(jpe?g|png|webp|bmp|gif)$/i;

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

function pickCover(dir) {
  const files = fs.readdirSync(dir).filter(f => IMG.test(f));
  if (!files.length) return null;
  const score = f => (/cover/i.test(f) ? 4 : 0) + (/\[co\]/i.test(f) ? 3 : 0) + (f === 'cover.jpg' ? 2 : 0);
  return files.sort((a, b) => score(b) - score(a) || a.localeCompare(b))[0];
}

let fixed = 0, ok = 0, noImg = 0, skipped = 0;
const changed = [];

for (const txt of walk(ROOT)) {
  const dir = path.dirname(txt);
  let d;
  try { d = decode(fs.readFileSync(txt)); } catch { skipped++; continue; }
  const lines = d.text.split(/\r?\n/);
  const isSong = lines.slice(0, 60).some(l => /^#(TITLE|ARTIST):/i.test(l));
  if (!isSong) { skipped++; continue; }

  const coverLine = lines.findIndex(l => /^#COVER:/i.test(l));
  const cur = coverLine >= 0 ? lines[coverLine].replace(/^#COVER:\s*/i, '').trim() : '';
  if (cur && fs.existsSync(path.join(dir, cur))) { ok++; continue; }

  const cand = pickCover(dir);
  if (!cand) { noImg++; continue; }

  const eol = d.text.includes('\r\n') ? '\r\n' : '\n';
  if (coverLine >= 0) {
    lines[coverLine] = `#COVER: ${cand}`;
  } else {
    // insert after the last leading #TAG line
    let i = 0;
    while (i < lines.length && (/^#/.test(lines[i]) || lines[i].trim() === '')) i++;
    // back up over trailing blank lines so tags stay together
    while (i > 0 && lines[i - 1].trim() === '') i--;
    lines.splice(i, 0, `#COVER: ${cand}`);
  }
  fs.writeFileSync(txt, encode({ enc: d.enc, text: lines.join(eol) }));
  fixed++;
  changed.push(`${path.relative(ROOT, txt)} -> ${cand}`);
}

console.log(JSON.stringify({ fixed, ok, noImg, skipped }, null, 2));
for (const c of changed.slice(0, 60)) console.log('  ' + c);
if (changed.length > 60) console.log(`  … and ${changed.length - 60} more`);
