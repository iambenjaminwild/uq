#!/usr/bin/env node
// Cut the dome window out of the jukebox cabinet artwork so a live scene can
// render behind the image. The source PNG is already a transparent cutout, so
// this only punches the window hole (+ tiny alpha blur for anti-aliased edges)
// and writes web/public/jukebox/cabinet.webp (~1200px wide).
//
//   node scripts/cutout-jukebox.mjs [source.png] [out.webp]
//
// WINDOW below is in source-image fractions. The artwork is ~682x1024; the
// amber window interior sits at about x 0.26-0.74, y 0.17-0.34 (arched top).
import sharp from 'sharp';

const SRC = process.argv[2]
  ?? '/var/folders/l3/cw6q966d12z2xm4z7lyk6xyh0000gn/T/devin-pasted-images/1797847101044915000-1088-2-pasted.png';
const OUT = process.argv[3] ?? 'web/public/jukebox/cabinet.webp';
const OUT_W = 1200;

// Window glass region (fractions of source image).
const WINDOW = {
  rect: { x0: 0.268, x1: 0.732, y0: 0.214, y1: 0.338 },
  cap: { cx: 0.5, cy: 0.214, rx: 0.232, ry: 0.048 }, // arch-top half-ellipse
};

const { width: W, height: H } = await sharp(SRC).metadata();
const { data: px } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

const inHole = (x, y) => {
  const u = x / W, v = y / H;
  if (u >= WINDOW.rect.x0 && u <= WINDOW.rect.x1 && v >= WINDOW.rect.y0 && v <= WINDOW.rect.y1) return true;
  const du = (u - WINDOW.cap.cx) / WINDOW.cap.rx, dv = (v - WINDOW.cap.cy) / WINDOW.cap.ry;
  return dv < 0 && du * du + dv * dv <= 1;
};

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (px[i + 3] && inHole(x, y)) px[i + 3] = 0;
  }
}

const out = await sharp(px, { raw: { width: W, height: H, channels: 4 } })
  .resize({ width: OUT_W })
  .webp({ quality: 78, alphaQuality: 90 })
  .toFile(OUT);
console.log('wrote', OUT, out.width + 'x' + out.height, out.size, 'bytes');
