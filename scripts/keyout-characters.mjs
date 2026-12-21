#!/usr/bin/env node
/**
 * keyout-characters — convert green-screen character clips to transparent
 * WebM (VP9 + alpha) for the UQ LIVE! podium "standee" mode (Presentation B).
 *
 * For every `name.mp4` in the input dir, writes `name.webm` beside it —
 * the 3D podium auto-detects the sibling .webm and renders the character
 * as an alpha-blended billboard standing on the lectern.
 *
 * Requires: ffmpeg + ffprobe on PATH.
 *
 *   node scripts/keyout-characters.mjs [inputDir] [--key 0x00ff00] [--sim 0.28] [--blend 0.06]
 *
 * Defaults: inputDir = web/public/stage/characters
 *   --key   chroma key colour (hex)            default 0x00ff00 (pure green)
 *   --sim   chromakey similarity 0..1          default 0.28
 *   --blend edge blend softness 0..1           default 0.06
 *
 * Output codec: libvpx-vp9 with -auto-alt-ref 0 (required or alpha dies),
 * yuva420p pix_fmt. Files stay ~2-4 MB for the short idle loops.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const OPT_NAMES = new Set(['--key', '--sim', '--blend']);
const positional = args.filter((a, i) => !a.startsWith('--') && !OPT_NAMES.has(args[i - 1]));
const inputDir = path.resolve(root, positional[0] ?? 'web/public/stage/characters');
const KEY = opt('key', '0x00ff00');
const SIM = opt('sim', '0.28');
const BLEND = opt('blend', '0.06');

const mp4s = fs.readdirSync(inputDir).filter(f => f.toLowerCase().endsWith('.mp4'));
if (!mp4s.length) { console.log(`no mp4s in ${inputDir}`); process.exit(0); }

for (const file of mp4s) {
  const src = path.join(inputDir, file);
  const dst = src.replace(/\.mp4$/i, '.webm');
  console.log(`keying ${file} → ${path.basename(dst)}`);
  execFileSync('ffmpeg', [
    '-y', '-i', src,
    '-vf', `chromakey=${KEY}:${SIM}:${BLEND}`,
    '-c:v', 'libvpx-vp9',
    '-auto-alt-ref', '0',          // REQUIRED — alt-ref frames drop the alpha channel
    '-pix_fmt', 'yuva420p',
    '-b:v', '1.2M', '-crf', '28',
    '-an',
    dst,
  ], { stdio: 'inherit' });
}
console.log(`done — ${mp4s.length} clip(s) keyed`);
