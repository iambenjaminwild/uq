/**
 * Generates build/icon.icns + build/icon.ico from web/public/icon-512.png
 * using png2icons (pure JS — no external tools, no committed binaries).
 */
import { createICNS, createICO, BICUBIC2 } from 'png2icons';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.resolve(desktop, '..', 'web', 'public', 'icon-512.png');
const outDir = path.join(desktop, 'build');
fs.mkdirSync(outDir, { recursive: true });

const png = fs.readFileSync(src);
const icns = createICNS(png, BICUBIC2, 0);
const ico = createICO(png, BICUBIC2, 0, true, false);
if (!icns || !ico) throw new Error('png2icons failed to convert icon-512.png');
fs.writeFileSync(path.join(outDir, 'icon.icns'), icns);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('icons → desktop/build/icon.{icns,ico}');
