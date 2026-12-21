#!/usr/bin/env node
// Prepare the jukebox cabinet artwork.
//
//   node scripts/cutout-jukebox.mjs [source.png] [out.webp] [--plates idle.jpg playing.jpg] [--2x]
//
// - Derives the dome-window mask by flood-filling from the window centre over
//   the cabinet cutout; the warm-amber interior is fillable, the dark-red rim
//   and its AA blends are the boundary, so the mask follows the real arch.
//   Enclosed dark areas (records, mechanism) are filled by reachability: any
//   pixel the background flood can't reach from the clamp-box border is part
//   of the mask — no per-row processing (per-row fills caused banding).
//   Then a morphological close + 1px gaussian feather, single channel.
//   Saved to web/public/jukebox/window-mask.png (kept for ?jbdebug=1 + tests).
// - Punches the window to alpha in cabinet.webp (anti-aliased, ~1px feather).
// - Re-keys near-white pixels connected to the image border (flood fill from
//   all four edges, luminance + saturation tolerance) and de-fringes edge
//   pixels so no white halo remains around the arch/crest/chrome.
// - With --plates, the close-ups are cropped to their glass interior, resized
//   to the mask's bounding box (lanczos3, + @2x variants) and composited with
//   the mask — everything outside the glass is alpha 0 in the exported WebP,
//   so no CSS mask is needed. Prints JBX_HOT.scene/record values.
// - With --2x, also exports cabinet@2x.webp (2400px wide) for zoomed views.
import sharp from 'sharp';
import path from 'node:path';

const argv = process.argv.slice(2);
const pi = argv.indexOf('--plates');
const plates = pi >= 0 ? argv.slice(pi + 1).filter(a => !a.startsWith('--')) : [];
const args = (pi >= 0 ? argv.slice(0, pi) : argv).filter(a => !a.startsWith('--'));
const SRC = args[0]
  ?? '/var/folders/l3/cw6q966d12z2xm4z7lyk6xyh0000gn/T/devin-pasted-images/1797852607970343000-1088-13-pasted.png';
const OUT = args[1] ?? 'web/public/jukebox/cabinet.webp';
const MASK_OUT = path.join(path.dirname(OUT), 'window-mask.png');
const HI = process.argv.includes('--2x');
const OUT_W = 1200;

const { width: W, height: H } = await sharp(SRC).metadata();
const { data: px } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

/* ---------- A2: re-key near-white connected to the border ---------- */
/* white-ish: high luminance, low saturation (kills jpeg halo + any baked
   white surrounding the art) — but never touch pixels already transparent */
const whitish = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx > 225 && (mx - mn) < 42;
};
const stack = new Int32Array(W * H * 2); let sp = 0;
const seen = new Uint8Array(W * H);
const seed = (x, y) => {
  if (x < 0 || y < 0 || x >= W || y >= H || seen[y * W + x]) return;
  const i = (y * W + x) * 4;
  if (px[i + 3] > 0 && whitish(px[i], px[i + 1], px[i + 2])) { seen[y * W + x] = 1; stack[sp++] = x; stack[sp++] = y; }
};
for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
let keyed = 0;
while (sp) {
  const y = stack[--sp], x = stack[--sp];
  px[(y * W + x) * 4 + 3] = 0; keyed++;
  seed(x + 1, y); seed(x - 1, y); seed(x, y + 1); seed(x, y - 1);
}
console.log(`edge re-key: ${keyed}px cleared`);

/* de-fringe: opaque pixels adjacent to transparency lose their white cast */
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
  const i = (y * W + x) * 4;
  if (!px[i + 3]) continue;
  const edge = !px[i - 4 + 3] || !px[i + 4 + 3] || !px[i - 4 * W + 3] || !px[i + 4 * W + 3];
  if (!edge) continue;
  const mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]);
  if (mx > 200 && mx - mn < 55) { // pale fringe → darken toward neutral warm grey
    const lum = Math.round(0.6 * px[i] + 0.3 * px[i + 1] + 0.1 * px[i + 2]);
    const d = Math.min(255, Math.round(lum * 0.82));
    px[i] = d; px[i + 1] = d; px[i + 2] = d;
  }
}

/* ---------- window mask: flood fill the amber interior ---------- */
const interior = (r, g, b) => r - b > 35 && g > 55 && b < 170 && r - g < 70;
const BOX = { x0: 0.15, x1: 0.85, y0: 0.08, y1: 0.42 };
const sx = Math.round(W * BOX.x0), ex = Math.round(W * BOX.x1);
const sy = Math.round(H * BOX.y0), ey = Math.round(H * BOX.y1);

const mask = new Uint8Array(W * H); // 255 = window interior
const passable = (x, y) => {
  const i = (y * W + x) * 4;
  return px[i + 3] > 0 && interior(px[i], px[i + 1], px[i + 2]) && !mask[y * W + x];
};
sp = 0;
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
/* fill enclosed holes WITHOUT per-row processing: flood the non-mask pixels
   from the clamp-box border; anything unreachable inside the box is enclosed
   by the glass (dark records, metal arms) and belongs to the mask */
const reach = new Uint8Array(W * H);
sp = 0;
const seedBg = (x, y) => { if (!mask[y * W + x] && !reach[y * W + x]) { reach[y * W + x] = 1; stack[sp++] = x; stack[sp++] = y; } };
for (let x = sx; x <= ex; x++) { seedBg(x, sy); seedBg(x, ey); }
for (let y = sy; y <= ey; y++) { seedBg(sx, y); seedBg(ex, y); }
while (sp) {
  const y = stack[--sp], x = stack[--sp];
  if (x > sx && !mask[y * W + x - 1] && !reach[y * W + x - 1]) { reach[y * W + x - 1] = 1; stack[sp++] = x - 1; stack[sp++] = y; }
  if (x < ex && !mask[y * W + x + 1] && !reach[y * W + x + 1]) { reach[y * W + x + 1] = 1; stack[sp++] = x + 1; stack[sp++] = y; }
  if (y > sy && !mask[(y - 1) * W + x] && !reach[(y - 1) * W + x]) { reach[(y - 1) * W + x] = 1; stack[sp++] = x; stack[sp++] = y - 1; }
  if (y < ey && !mask[(y + 1) * W + x] && !reach[(y + 1) * W + x]) { reach[(y + 1) * W + x] = 1; stack[sp++] = x; stack[sp++] = y + 1; }
}
let holes = 0;
for (let y = sy; y <= ey; y++) for (let x = sx; x <= ex; x++)
  if (!mask[y * W + x] && !reach[y * W + x]) { mask[y * W + x] = 255; holes++; }

/* morphological close (separable radius 3): fills thin crevices along the rim */
const close = (src, r) => {
  const t = new Uint8Array(W * H), d = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // horizontal dilate
    let m = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < W && src[y * W + xx]) { m = 255; break; } }
    t[y * W + x] = m;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // vertical dilate
    let m = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < H && t[yy * W + x]) { m = 255; break; } }
    d[y * W + x] = m;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // vertical erode
    let m = 255;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy < 0 || yy >= H || !d[yy * W + x]) { m = 0; break; } }
    t[y * W + x] = m;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // horizontal erode
    let m = 255;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx < 0 || xx >= W || !t[y * W + xx]) { m = 0; break; } }
    mask[y * W + x] = m;
  }
};
close(mask, 3);
console.log(`window mask: ${filled}px amber + ${holes}px enclosed, bbox x ${(bx0 / W).toFixed(3)}-${(bx1 / W).toFixed(3)}, y ${(by0 / H).toFixed(3)}-${(by1 / H).toFixed(3)}`);
console.log(`JBX_HOT.scene = { x: ${(bx0 / W * 100).toFixed(1)}, y: ${(by0 / H * 100).toFixed(1)}, w: ${((bx1 - bx0 + 1) / W * 100).toFixed(1)}, h: ${((by1 - by0 + 1) / H * 100).toFixed(1)} }`);

/* feather the mask edge ~1px */
// NOTE: blur().raw() returns 3 channels even for 1-channel input — extractChannel forces 1
const { data: sm, info: smInfo } = await sharp(mask, { raw: { width: W, height: H, channels: 1 } })
  .blur(1.1).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
if (smInfo.channels !== 1) throw new Error('mask channel mismatch');
await sharp(sm, { raw: { width: W, height: H, channels: 1 } })
  .resize({ width: OUT_W }).png().toFile(MASK_OUT);

/* punch the window */
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const m = sm[y * W + x];
    if (m) {
      const i = (y * W + x) * 4;
      px[i + 3] = Math.round(px[i + 3] * (255 - m) / 255);
    }
  }
}

/* snap sub-8 alpha noise to 0 so corners are exactly transparent */
for (let i = 0; i < W * H; i++) if (px[i * 4 + 3] < 8) px[i * 4 + 3] = 0;

const out = await sharp(px, { raw: { width: W, height: H, channels: 4 } })
  .resize({ width: OUT_W })
  .webp({ quality: 78, alphaQuality: 100 })
  .toFile(OUT);
console.log('wrote', OUT, out.width + 'x' + out.height, out.size, 'bytes');

if (HI) {
  const hi = await sharp(px, { raw: { width: W, height: H, channels: 4 } })
    .resize({ width: 2400 })
    .webp({ quality: 82, alphaQuality: 100 })
    .toFile(OUT.replace('.webp', '@2x.webp'));
  console.log('wrote', OUT.replace('.webp', '@2x.webp'), hi.width + 'x' + hi.height, hi.size, 'bytes');
}

/* ---------- A1: bake the mask into the plates ---------- */
if (plates.length === 2) {
  const PW = 900, PH = 675; // plate export size
  /* flood-fill the glass interior of the idle plate from its centre: the
     warm amber field is fillable, the red rim / white surround bound it */
  const { data: pp } = await sharp(plates[0]).resize({ width: PW })
    .raw().toBuffer({ resolveWithObject: true });
  const plateInterior = (r, g, b) => r - b > 30 && r - g < 80 && g > 45;
  const pmask = new Uint8Array(PW * PH);
  sp = 0;
  stack[sp++] = Math.round(PW * 0.5); stack[sp++] = Math.round(PH * 0.55);
  while (sp) {
    const y = stack[--sp], x = stack[--sp];
    if (x < 0 || y < 0 || x >= PW || y >= PH || pmask[y * PW + x]) continue;
    const i = (y * PW + x) * 3;
    if (!plateInterior(pp[i], pp[i + 1], pp[i + 2])) continue;
    pmask[y * PW + x] = 1;
    stack[sp++] = x + 1; stack[sp++] = y;
    stack[sp++] = x - 1; stack[sp++] = y;
    stack[sp++] = x; stack[sp++] = y + 1;
    stack[sp++] = x; stack[sp++] = y - 1;
  }
  /* holes inside the plate interior (dark stack/record) — same reachability
     approach as the window mask, no per-row fills */
  const pre = new Uint8Array(PW * PH);
  sp = 0;
  const pseed = (x, y) => { if (!pmask[y * PW + x] && !pre[y * PW + x]) { pre[y * PW + x] = 1; stack[sp++] = x; stack[sp++] = y; } };
  for (let x = 0; x < PW; x++) { pseed(x, 0); pseed(x, PH - 1); }
  for (let y = 0; y < PH; y++) { pseed(0, y); pseed(PW - 1, y); }
  while (sp) {
    const y = stack[--sp], x = stack[--sp];
    if (x > 0 && !pmask[y * PW + x - 1] && !pre[y * PW + x - 1]) { pre[y * PW + x - 1] = 1; stack[sp++] = x - 1; stack[sp++] = y; }
    if (x < PW - 1 && !pmask[y * PW + x + 1] && !pre[y * PW + x + 1]) { pre[y * PW + x + 1] = 1; stack[sp++] = x + 1; stack[sp++] = y; }
    if (y > 0 && !pmask[(y - 1) * PW + x] && !pre[(y - 1) * PW + x]) { pre[(y - 1) * PW + x] = 1; stack[sp++] = x; stack[sp++] = y - 1; }
    if (y < PH - 1 && !pmask[(y + 1) * PW + x] && !pre[(y + 1) * PW + x]) { pre[(y + 1) * PW + x] = 1; stack[sp++] = x; stack[sp++] = y + 1; }
  }
  let ix0 = PW, ix1 = 0, iy0 = PH, iy1 = 0;
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    if (!pmask[y * PW + x] && !pre[y * PW + x]) pmask[y * PW + x] = 1;
    if (pmask[y * PW + x]) {
      if (x < ix0) ix0 = x; if (x > ix1) ix1 = x;
      if (y < iy0) iy0 = y; if (y > iy1) iy1 = y;
    }
  }
  console.log(`plate interior: x ${ix0}-${ix1} (${((ix1 - ix0) / PW * 100).toFixed(1)}% w), y ${iy0}-${iy1} (${((iy1 - iy0) / PH * 100).toFixed(1)}% h)`);

  /* the interior crop is resized to the mask's bounding-box aspect at ~800px
     wide, then the blurred mask is applied to the alpha channel pixel-by-
     pixel — plate = scene-rect shaped, fully transparent outside the glass */
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  const EW = 800, EH = Math.round(EW * bh / bw);

  const iw = ix1 - ix0, ih = iy1 - iy0;
  /* 1x at the scene-rect size, 2x for dpr>=1.5 / zoom — lanczos3 both ways */
  for (const [i, base] of ['window-idle', 'window-playing'].entries()) {
    const meta = await sharp(plates[i]).metadata();
    const sx = meta.width / PW, sy = meta.height / PH;
    const crop = { left: Math.round(ix0 * sx), top: Math.round(iy0 * sy), width: Math.round(iw * sx), height: Math.round(ih * sy) };
    for (const mult of [1, 2]) {
      const ew = EW * mult, eh = EH * mult;
      // NOTE: extract+resize().raw() also widens 1-channel input to RGB —
      // extractChannel(0) forces single-channel output (the banding bug)
      const { data: mc, info: mcInfo } = await sharp(sm, { raw: { width: W, height: H, channels: 1 } })
        .extract({ left: bx0, top: by0, width: bw, height: bh })
        .resize(ew, eh, { fit: 'fill', kernel: 'lanczos3' })
        .extractChannel(0).raw().toBuffer({ resolveWithObject: true });
      if (mcInfo.channels !== 1) throw new Error('plate mask channel mismatch');
      const { data: cp } = await sharp(plates[i])
        .extract(crop)
        .resize(ew, eh, { fit: 'fill', kernel: 'lanczos3' }).ensureAlpha()
        .raw().toBuffer({ resolveWithObject: true });
      for (let px2 = 0; px2 < ew * eh; px2++) {
        cp[px2 * 4 + 3] = Math.round(cp[px2 * 4 + 3] * mc[px2] / 255);
        if (cp[px2 * 4 + 3] < 8) cp[px2 * 4 + 3] = 0; // snap lossy-alpha noise to 0
      }
      const name = `${base}${mult === 2 ? '@2x' : ''}.webp`;
      const o = await sharp(cp, { raw: { width: ew, height: eh, channels: 4 } })
        .webp({ quality: 82, alphaQuality: 100 })
        .toFile(path.join(path.dirname(OUT), name));
      console.log('wrote', name, o.width + 'x' + o.height, o.size, 'bytes');
    }
  }

  /* measure the baked record ellipse on the playing plate → JBX_HOT.record
     in scene coords. The vinyl fills whole columns/rows, while the cast
     shadow and the record stack are sparse — so we keep only columns where
     >40% of the scan band is dark, then rows dark across those columns. */
  const { data: rp } = await sharp(plates[1]).resize({ width: PW })
    .raw().toBuffer({ resolveWithObject: true });
  const lum = (x, y) => { const i = (y * PW + x) * 3; return 0.6 * rp[i] + 0.3 * rp[i + 1] + 0.1 * rp[i + 2]; };
  const sy0 = Math.round(iy0 + ih * 0.5), sy1 = Math.round(iy0 + ih * 0.97);
  const sx0 = Math.round(ix0 + iw * 0.02), sx1 = Math.round(ix0 + iw * 0.92);
  /* the record is the widest low-luminance run on each row (the vinyl's
     sheen varies, but it's always darker than the amber glass behind it);
     rows whose longest run is wide belong to the ellipse */
  let rx0 = PW, rx1 = 0, ry0 = PH, ry1 = 0;
  const rows = [];
  let best = 0;
  for (let y = sy0; y <= sy1; y++) {
    let bl = -1, bw2 = 0, st = -1;
    for (let x = sx0; x < sx1; x++) {
      const d = lum(x, y) < 120;
      if (d && st < 0) st = x;
      if ((!d || x === sx1 - 1) && st >= 0) {
        if (x - st > bw2) { bw2 = x - st; bl = st; }
        st = -1;
      }
    }
    rows.push({ y, bl, bw2 });
    if (bw2 > best) best = bw2;
  }
  /* canonical x = the widest row's run; y extent = rows >= 60% of it */
  for (const r of rows) if (r.bw2 > best * 0.98) { rx0 = r.bl; rx1 = r.bl + r.bw2; break; }
  for (const r of rows) if (r.bw2 > best * 0.6) { if (r.y < ry0) ry0 = r.y; ry1 = r.y; }
  console.log(`JBX_HOT.record (scene %) = { x: ${((rx0 - ix0) / iw * 100).toFixed(1)}, y: ${((ry0 - iy0) / ih * 100).toFixed(1)}, w: ${((rx1 - rx0) / iw * 100).toFixed(1)}, h: ${((ry1 - ry0) / ih * 100).toFixed(1)} }`);
}
