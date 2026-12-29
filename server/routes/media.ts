// Routes extracted from server/index.ts — verbatim move, no functional change.
import fs from 'node:fs';
import path from 'node:path';
import { AUDIO_LAYERS, KEY_SHIFT_RANGE, renderAudio, type AudioLayer } from '../keyshift.js';
import { resolveMedia, streamFile } from '../media.js';
import { stemSet } from '../stems.js';
import { spawn } from 'node:child_process';
import { dedupe } from '../asyncDedupe.js';

import type { RouteDeps } from '../index.js';

export function registerMediaRoutes(d: RouteDeps): void {
const { UQ_DATA_DIR, app, config, fileSafe, labOn, library, mediaHandler, micStreamClients } = d;

/** One ffmpeg proxy build per output file at a time (see dedupe). */
const proxyInflight = new Map<string, Promise<boolean>>();

app.get('/media/audio/:id/render', async (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'song not found' });
  const n = parseInt(String(req.query.semitones ?? '0'), 10);
  if (!Number.isInteger(n) || Math.abs(n) > KEY_SHIFT_RANGE) {
    return res.status(400).json({ error: `semitones must be an integer within ±${KEY_SHIFT_RANGE}` });
  }
  const layer = String(req.query.layer ?? 'mix');
  if (!AUDIO_LAYERS.includes(layer as AudioLayer)) {
    return res.status(400).json({ error: `layer must be one of ${AUDIO_LAYERS.join(', ')}` });
  }
  const file = resolveMedia(config.songsDir, song, 'audio');
  if (!file) return res.status(404).json({ error: 'audio not found' });
  if (n === 0 && layer === 'mix') return streamFile(req, res, file);
  // Real ML stems beat the mid/side cut when this audio was separated —
  // feed the stem wav through the same render pipeline (key shift still works).
  let src = file, effLayer = layer;
  if (layer !== 'mix') {
    const stems = stemSet(UQ_DATA_DIR, song.id, file);
    if (stems) { src = layer === 'vocals' ? stems.vocals : stems.instrumental; effLayer = 'mix'; }
  }
  const out = await renderAudio(UQ_DATA_DIR, song.id, src, { semitones: n, layer: effLayer as AudioLayer });
  if (!out) return res.status(503).json({ error: 'ffmpeg/ffprobe unavailable' });
  streamFile(req, res, out);
});

app.get('/media/audio/:id', mediaHandler('audio'));

app.get('/media/cover/:id', mediaHandler('cover'));

app.get('/media/background/:id', mediaHandler('background'));

app.get('/media/video/:id', mediaHandler('video'));

// Low-res proxy for scrubbing — Studio's filmstrip decodes this instead of
// the full-res source. Cached under UQ_DATA_DIR keyed by song id; rebuilt
// when the source is newer. 503 → the client falls back to the original.
app.get('/media/video/:id/proxy', async (req, res) => {
  const song = library.song(req.params.id);
  const file = song ? resolveMedia(config.songsDir, song, 'video') : null;
  if (!song || !file) return res.status(404).json({ error: 'video not found' });
  const dir = path.join(UQ_DATA_DIR, '.ultraqueue-proxies');
  const out = path.join(dir, `${fileSafe(song.id) || 'video'}.mp4`);
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(file).mtimeMs) {
    return streamFile(req, res, out);
  }
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${out}.tmp.mp4`;
  // Dedupe — a filmstrip retry (or a second Studio window) while the first
  // encode runs must not spawn a parallel ffmpeg.
  const ok = await dedupe(proxyInflight, out, () => new Promise<boolean>(resolve => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    const child = spawn('ffmpeg', ['-y', '-v', 'error', '-i', file,
      '-vf', 'scale=480:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32',
      '-an', '-movflags', '+faststart', tmp]);
    child.on('close', code => finish(code === 0 && fs.existsSync(tmp)));
    child.on('error', () => finish(false));
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(false); }, 120_000).unref();
  }));
  if (!ok) { try { fs.unlinkSync(tmp); } catch { /* partial */ } return res.status(503).json({ error: 'ffmpeg unavailable' }); }
  fs.renameSync(tmp, out);
  streamFile(req, res, out);
});

app.get('/api/mic/stream', (req, res) => {
  if (!labOn('mic')) return res.status(403).json({ error: 'Phone mic is off (Settings → Labs)' });
  res.writeHead(200, {
    'Content-Type': 'audio/L16;rate=48000;channels=1',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  micStreamClients.add(res);
  req.on('close', () => micStreamClients.delete(res));
});

}
