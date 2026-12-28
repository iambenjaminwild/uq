// Routes extracted from server/index.ts — verbatim move, no functional change.
import fs from 'node:fs';
import path from 'node:path';
import { AUDIO_LAYERS, KEY_SHIFT_RANGE, renderAudio, type AudioLayer } from '../keyshift.js';
import { resolveMedia, streamFile } from '../media.js';
import { stemSet } from '../stems.js';

import type { RouteDeps } from '../index.js';

export function registerMediaRoutes(d: RouteDeps): void {
const { UQ_DATA_DIR, app, config, labOn, library, mediaHandler, micStreamClients } = d;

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
