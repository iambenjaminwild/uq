#!/usr/bin/env node
// Prepare the jukebox cabinet artwork.
//
//   node scripts/cutout-jukebox.mjs [source.png] [out.webp] [--plates idle.jpg playing.jpg]
//
// - Derives the dome-window mask by flood-filling from the window centre over
//   the cabinet cutout; the dark-red rim (high R, low G/B) is the boundary, so
//   the mask follows the real arch. Saved to web/public/jukebox/window-mask.png
//   (used as CSS mask-image so live window content can't leak past the glass).
// - Punches the window to alpha in cabinet.webp (anti-aliased, ~1px feather).
// - With --plates, exports the idle/playing window close-ups as
//   window-idle.webp / window-playing.webp (~900px, q80).
import sharp from 'sharp';
import path from 'node:path';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const SRC = args[0]
  ?? '/var/folders/l3/cw6q966d12z2xm4z7lyk6xyh0000gn/T/devin-pasted-images/1797847101044915000-1088-2-pasted.png';
const OUT = args[1] ?? 'web/public/jukebox/cabinet.webp';
const MASK_OUT = path.join(path.dirname(OUT), 'window-mask.png');
const PUNCH = process.argv.includes('--punch'); // kept for compat; window is always punched now
const plates = process.argv.includes('--plates')
  ? process.argv.slice(process.argv.indexOf('--plates') + 1) : [];
const OUT_W = 1200;

const { width: W, height: H } = await sharp(SRC).metadata();
const { data: px } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

/* window interior is the warm amber field; the dark-red rim, its blends,
   the cream band and the rainbow tubes all fail this test */
const interior = (r, g, b) => r - b > 35 && g > 55 && b < 170 && r - g < 70;
/* stay inside a generous dome region so nothing escapes through AA gaps */
const BOX = { x0: 0.15, x1: 0.85, y0: 0.08, y1: 0.42 };
const sx = Math.round(W * BOX.x0), ex = Math.round(W * BOX.x1);
const sy = Math.round(H * BOX.y0), ey = Math.round(H * BOX.y1);

const mask = new Uint8Array(W * H); // 255 = window interior
const passable = (x, y) => {
  const i = (y * W + x) * 4;
  return px[i + 3] > 0 && interior(px[i], px[i + 1], px[i + 2]) && !mask[y * W + x];
};
const stack = new Int32Array(W * H * 2); let sp = 0;
stack[sp++] = Math.round(W * 0.5); stack[sp++] = Math.round(H * 0.29);
let bx0 = W, bx1 = 0, by0 = H, by1 = 0, filled = 0;
while (sp) {
  const y = stack[--sp], x = stack[--sp];
  if (x < sx || x > ex || y < sy || y > ey || !passable(x, y)) continue;
  mask[y * W + x] = 255; filled++;
  if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
  if (y < by0) by0 = y; if (y > by1) by1 = y;
  stack[sp++] = x + 1; stack[sp++] = y;
  stack[sp++] = x - 1; stack[sp++] = y;
  stack[sp++] = x; stack[sp++] = y + 1;
  stack[sp++] = x; stack[sp++] = y - 1;
}
if (bx0 <= sx || bx1 >= ex || by0 <= sy || by1 >= ey) {
  throw new Error('window flood escaped the clamp box — rim test or seed is wrong');
}
/* fill interior holes: dark records / metal inside the glass are enclosed
   between the mask extremes on each row */
for (let y = by0; y <= by1; y++) {
  let l = -1, r = -1;
  for (let x = bx0; x <= bx1; x++) if (mask[y * W + x]) { if (l < 0) l = x; r = x; }
  if (l >= 0) for (let x = l; x <= r; x++) mask[y * W + x] = 255;
}
console.log(`window mask: ${filled}px, bbox x ${(bx0 / W).toFixed(3)}-${(bx1 / W).toFixed(3)}, y ${(by0 / H).toFixed(3)}-${(by1 / H).toFixed(3)}`);

/* feather the mask edge ~1px; raw copy for punching + PNG for CSS mask-image */
// NOTE: blur().raw() returns 3 channels even for 1-channel input — extractChannel forces 1
const { data: sm, info: smInfo } = await sharp(mask, { raw: { width: W, height: H, channels: 1 } })
  .blur(1.1).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
if (smInfo.channels !== 1) throw new Error('mask channel mismatch');
await sharp(sm, { raw: { width: W, height: H, channels: 1 } })
  .resize({ width: OUT_W }).png().toFile(MASK_OUT);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const m = sm[y * W + x]; // 1-channel raw
    if (m) {
      const i = (y * W + x) * 4;
      px[i + 3] = Math.round(px[i + 3] * (255 - m) / 255);
    }
  }
}

const out = await sharp(px, { raw: { width: W, height: H, channels: 4 } })
  .resize({ width: OUT_W })
  .webp({ quality: 78, alphaQuality: 90 })
  .toFile(OUT);
console.log('wrote', OUT, out.width + 'x' + out.height, out.size, 'bytes;', MASK_OUT, PUNCH ? '(legacy --punch ignored)' : '');

if (plates.length === 2) {
  for (const [i, name] of ['window-idle.webp', 'window-playing.webp'].entries()) {
    const o = await sharp(plates[i]).resize({ width: 900 }).webp({ quality: 80 })
      .toFile(path.join(path.dirname(OUT), name));
    console.log('wrote', name, o.width + 'x' + o.height, o.size, 'bytes');
  }
}
