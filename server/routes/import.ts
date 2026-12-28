// Routes extracted from server/index.ts — verbatim move, no functional change.
import * as importer from '../importer.js';
import { streamFile } from '../media.js';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { RouteDeps } from '../index.js';

export function registerImportRoutes(d: RouteDeps): void {
const { UQ_DATA_DIR, app, broadcastParty, config, handleImportMeta, io, library, requirePin, store, usdb } = d;

app.get('/api/import/tools', async (_req, res) => {
  const tools = await importer.importTools();
  res.json({ ...tools, usdbLoggedIn: usdb.isLoggedIn() });
});

app.post('/api/import/probe', requirePin, async (req, res) => {
  const url = String(req.body?.url ?? '').trim();
  if (!/^(https?:\/\/)?([\w-]+\.)?(youtube\.com|youtu\.be)\//.test(url))
    return res.status(400).json({ error: 'a YouTube URL is required' });
  const p = await importer.probe(url);
  if (!p) return res.status(502).json({ error: 'could not read that video — check the URL' });
  res.json(p);
});

app.get('/api/import/mb', requirePin, handleImportMeta);

app.get('/api/import/meta', requirePin, handleImportMeta);

app.post('/api/import/usdb-txt', requirePin, async (req, res) => {
  const { artist, title } = req.body ?? {};
  if (!artist || !title) return res.status(400).json({ error: 'artist+title required' });
  if (!usdb.isLoggedIn() && !(await store.ensureLogin()))
    return res.status(400).json({ error: 'usdb not connected' });
  const hit = await importer.usdbChart(usdb, String(artist), String(title));
  res.json(hit ? { found: true, id: hit.id, txt: hit.txt } : { found: false });
});

app.post('/api/import/download', requirePin, async (req, res) => {
  const { url, videoId, video } = req.body ?? {};
  const id = String(videoId || `imp${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = importer.stagingDir(UQ_DATA_DIR);
  const audio = await importer.downloadAudio(String(url), path.join(dir, `${id}-audio`));
  if (!audio) return res.status(502).json({ error: 'audio download failed' });
  let videoFile: string | null = null;
  if (video) videoFile = await importer.downloadVideo(String(url), path.join(dir, `${id}-video`));
  res.json({ ok: true, audio, audioFile: path.basename(audio), video: videoFile });
});

app.get('/api/import/audio/:file', (req, res) => {
  const safe = path.basename(String(req.params.file ?? ''));
  if (!safe || safe !== req.params.file) return res.status(400).end();
  const dir = importer.stagingDir(UQ_DATA_DIR);
  const full = path.join(dir, safe);
  if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) return res.status(404).end();
  streamFile(req, res, full);
});

app.post('/api/import/auto-chart', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const artist = String(b.artist ?? '').trim();
  const title = String(b.title ?? '').trim();
  const album = String(b.album ?? '').trim();
  const durationS = Number(b.durationS ?? b.duration ?? 200) || 200;
  const url = String(b.url ?? '').trim();
  const duet = !!b.duet;
  const stage = importer.stagingDir(UQ_DATA_DIR);
  const audioPath = typeof b.audio === 'string' && b.audio.startsWith(stage) && fs.existsSync(b.audio)
    ? b.audio : null;

  try {
    if (typeof b.usdbTxt === 'string' && b.usdbTxt.trim()) {
      const parsed = importer.parseUltToStructured(b.usdbTxt);
      return res.json({
        source: 'usdb',
        synced: true,
        pitchAnalyzed: true,
        bpm: parsed.bpm,
        gapMs: parsed.gapMs,
        duet: parsed.duet,
        duetP1: parsed.duetP1,
        duetP2: parsed.duetP2,
        phrases: parsed.phrases,
        rawLyrics: parsed.phrases.map(p => p.notes.map(n => n.text).join('').trim()).join('\n'),
      });
    }

    const auto = await importer.fetchAutoLyrics({ artist, title, album, durationS, url, tmpDir: stage });
    const chart = await importer.buildStructuredChart({
      lines: auto.lines,
      source: auto.source === 'none' ? 'blank' : auto.source,
      synced: auto.synced,
      durationS,
      audioPath,
      duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/import/parse-lyrics', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const text = String(b.text ?? '');
  const durationS = Number(b.durationS ?? b.duration ?? 200) || 200;
  const bpm = b.bpm ? Number(b.bpm) : undefined;
  const gapMs = b.gapMs !== undefined && b.gapMs !== '' ? Number(b.gapMs) : undefined;
  const duet = !!b.duet;
  const stage = importer.stagingDir(UQ_DATA_DIR);
  const audioPath = typeof b.audio === 'string' && b.audio.startsWith(stage) && fs.existsSync(b.audio)
    ? b.audio : null;

  try {
    // Detect if user pasted synced LRC timestamps or raw .ult text
    if (/^\s*#TITLE:/im.test(text) || /^[:*F]\s+-?\d+\s+\d+\s+-?\d+/m.test(text)) {
      const parsed = importer.parseUltToStructured(text);
      return res.json({
        source: 'paste',
        synced: true,
        pitchAnalyzed: true,
        bpm: parsed.bpm,
        gapMs: parsed.gapMs,
        duet: parsed.duet,
        duetP1: parsed.duetP1,
        duetP2: parsed.duetP2,
        phrases: parsed.phrases,
        rawLyrics: parsed.phrases.map(p => p.notes.map(n => n.text).join('').trim()).join('\n'),
      });
    }
    const hasLrc = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(text);
    const lines: importer.TimedLine[] = hasLrc
      ? importer.parseLrc(text, durationS)
      : text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(t => ({ startS: null, endS: null, text: t }));
    const chart = await importer.buildStructuredChart({
      lines,
      source: 'manual',
      synced: hasLrc,
      bpm,
      gapMs,
      durationS,
      audioPath,
      duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/import/create', requirePin, async (req, res) => {
  const b = req.body ?? {};
  const artist = String(b.artist ?? '').trim();
  const title = String(b.title ?? '').trim();
  const album = String(b.album ?? '').trim();
  const audio = String(b.audio ?? '');
  if (!artist || !title || !audio.startsWith(importer.stagingDir(UQ_DATA_DIR)))
    return res.status(400).json({ error: 'artist, title and a staged audio file are required' });

  // Download cover first so we only write #COVER:cover.jpg if it actually exists
  let coverTmp: string | null = null;
  if (b.coverUrl) {
    try {
      const r = await fetch(String(b.coverUrl), { signal: AbortSignal.timeout(15_000) });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 500) {
          coverTmp = path.join(importer.stagingDir(UQ_DATA_DIR), `cov-${Date.now().toString(36)}.jpg`);
          fs.writeFileSync(coverTmp, buf);
        }
      }
    } catch { /* cover optional */ }
  } else if (b.coverTmp && fs.existsSync(String(b.coverTmp))) {
    coverTmp = String(b.coverTmp);
  }

  const mp3 = 'song.mp3';
  const cover = coverTmp ? 'cover.jpg' : undefined;
  const video = b.video ? 'video.mp4' : undefined;
  const duetMode: 'solo' | 'duet' | 'both' = b.duetMode === 'both'
    ? 'both'
    : (b.duetMode === 'duet' || b.duet) ? 'duet' : 'solo';
  const duetSpec = { p1: String(b.duetP1 || 'P1'), p2: String(b.duetP2 || 'P2') };

  const buildTxtFor = (asDuet: boolean, outTitle: string): string => {
    const tags = asDuet ? 'Imported, Duet' : 'Imported';
    const metaTags = {
      artist, title: outTitle, album,
      year: String(b.year ?? '').trim(),
      genre: String(b.genre ?? '').trim(),
      language: String(b.language ?? '').trim(),
      edition: String(b.edition ?? '').trim(),
      tags,
    };
    if (Array.isArray(b.phrases) && b.phrases.length > 0) {
      let phList = b.phrases as importer.ChartPhrase[];
      if (asDuet && !phList.some(p => p.part === 2 || p.part === 'both') && phList.length > 1) {
        phList = importer.smartAutoAssignDuet(phList, Number(b.bpm) || 120, Number(b.gap) || 0);
      }
      return importer.serializeStructuredToUlt({
        ...metaTags,
        bpm: Number(b.bpm) || 120,
        gapMs: Number(b.gap) || 0,
        mp3, cover, video,
        duet: asDuet ? duetSpec : undefined,
        phrases: phList,
      });
    }
    if (b.chartTxt) {
      return importer.repointUsdbTxt(String(b.chartTxt), mp3, cover, video, metaTags);
    }
    const lines = Array.isArray(b.lyrics) ? b.lyrics.map(String) : String(b.lyrics ?? '').split('\n');
    return importer.chartFromLines({
      ...metaTags,
      bpm: Number(b.bpm) || 120, gapMs: Number(b.gap) || 1500,
      mp3, cover, video,
      lines, durationS: Number(b.duration) || 200,
      duet: asDuet ? duetSpec : undefined,
    });
  };

  try {
    const createdIds: string[] = [];
    const baseTitle = title.replace(/\s*[\[\(]\s*duet\s*[\]\)]\s*$/i, '').trim() || title;
    const duetTitle = /[\[\(]\s*duet\s*[\]\)]/i.test(title) ? title : `${baseTitle} [DUET]`;

    if (duetMode === 'solo' || duetMode === 'both') {
      const soloTitle = duetMode === 'both' ? baseTitle : title;
      const out = importer.writeSong({
        songsDir: config.songsDir, artist, title: soloTitle, audioTmp: audio,
        coverTmp, videoTmp: b.video ? String(b.video) : null,
        txt: buildTxtFor(false, soloTitle),
      });
      createdIds.push(out.id);
    }
    if (duetMode === 'duet' || duetMode === 'both') {
      const out = importer.writeSong({
        songsDir: config.songsDir, artist, title: duetTitle, audioTmp: audio,
        coverTmp, videoTmp: b.video ? String(b.video) : null,
        txt: buildTxtFor(true, duetTitle),
      });
      createdIds.push(out.id);
    }

    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: createdIds });
    res.json({ ok: true, id: createdIds[0], ids: createdIds });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

}
