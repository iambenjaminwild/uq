/**
 * Populates desktop/bin/ with the external binaries the server spawns by
 * name (they're put first on the child's PATH via buildServerEnv):
 *
 *   ffmpeg  — from the ffmpeg-static npm package (per-platform binary)
 *   ffprobe — from @ffprobe-installer/ffprobe (per-platform binary)
 *   yt-dlp  — downloaded from the official GitHub release (pinned below)
 *
 * Usage: node scripts/fetch-binaries.mjs [--platform darwin|win32] [--arch arm64|x64]
 * Defaults to the current platform/arch. Run before `electron-builder`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const YT_DLP_VERSION = '2025.12.08';
const YT_DLP_FILES = {
  'darwin-arm64': 'yt-dlp_macos',
  'win32-x64': 'yt-dlp.exe',
};

const arg = name => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const platform = arg('platform') ?? process.platform;
const arch = arg('arch') ?? process.arch;
const key = `${platform}-${arch}`;

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binDir = path.join(desktop, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const ext = platform === 'win32' ? '.exe' : '';

function copyBin(srcPath, name) {
  const dest = path.join(binDir, name + ext);
  fs.copyFileSync(srcPath, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`${name + ext} ← ${srcPath}`);
}

// ffmpeg — resolve the ffmpeg-static entry without executing its postinstall
if (platform === 'darwin' && arch === 'arm64') {
  copyBin(path.join(desktop, 'node_modules', 'ffmpeg-static', 'ffmpeg'), 'ffmpeg');
} else if (platform === 'win32' && arch === 'x64') {
  copyBin(path.join(desktop, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'), 'ffmpeg');
} else {
  console.warn(`[fetch-binaries] no ffmpeg bundle for ${key} — expecting it on PATH`);
}

// ffprobe — @ffprobe-installer maps platform/arch dirs
const probeDir = path.join(desktop, 'node_modules', '@ffprobe-installer', `${platform}-${arch}`);
const probeBin = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
if (fs.existsSync(path.join(probeDir, probeBin))) {
  copyBin(path.join(probeDir, probeBin), 'ffprobe');
} else {
  console.warn(`[fetch-binaries] no ffprobe bundle for ${key} — expecting it on PATH`);
}

// yt-dlp — official single-file release
const ytFile = YT_DLP_FILES[key];
if (ytFile) {
  const url = `https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/${ytFile}`;
  const dest = path.join(binDir, 'yt-dlp' + ext);
  if (!fs.existsSync(dest) || process.env.UQ_REFRESH_BINS === '1') {
    console.log(`yt-dlp${ext} ← ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`yt-dlp download failed: HTTP ${res.status}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    fs.chmodSync(dest, 0o755);
  } else {
    console.log(`yt-dlp${ext} already present`);
  }
} else {
  console.warn(`[fetch-binaries] no yt-dlp bundle for ${key} — expecting it on PATH`);
}
console.log('bin/ ready for', key);
