import type { ArtistInfo, StudioProject } from './types.js';
// Routes extracted from server/index.ts — verbatim move, no functional change.
import { autoFixPhrases, autoFixSummary, censorPhrases } from '../../web/src/chartUtils.js';
import { normalizeBpmPlan, rescaleBeats } from '../../web/src/studioLogic.js';
import { chartQuality } from '../chartQuality.js';
import { applyTemplateSpec, fallbackSpec, isArtistCollection, renderCover, sanitizeSpec, scoreCoverSpec } from '../collectionArt.js';
import { evalCollection, genreKey, isCollectionSort, type Collection } from '../collections.js';
import { decodeUlt } from '../encoding.js';
import * as importer from '../importer.js';
import { cachedLoudness, measureLoudness, storeLoudness } from '../loudness.js';
import { streamFile } from '../media.js';
import { playlistFileName, serializePlaylist } from '../playlists.js';
import { sniffBytes } from '../sniff.js';
import { normArtist } from '../stage.js';
import { state } from '../state.js';
import { writeJsonAtomic } from '../atomicWrite.js';
import { jobCancelled, newStudioJob, patchJob } from '../studioJobs.js';
import { backupOriginal, updateUltTags } from '../ult.js';
import { ytdlpAudio } from '../usdb.js';
import express from 'express';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { RouteDeps } from '../index.js';

export function registerLibraryRoutes(d: RouteDeps): void {
const { AUDIO_EXTS, COLLECTION_FIELDS, COLLECTION_OPS, EDITABLE_TAGS, FEAT_RE, MB, MEMORIES_DIR, STUDIO_PROJECTS_DIR, TRASH_DIR, TRASH_KEEP_MS, UQ_DATA_DIR, VIDEO_EXTS, albumFill, app, applyAudioTagAndRescan, artistImageCache, artistInfoCache, audioJobs, audioSeconds, bgJobs, broadcastParty, cleanName, collectionCtx, collectionsRepo, combinedHistory, config, evalCollections, fetchableVideos, fileSafe, host, integrations, io, labOn, library, llmChat, llmJson, llmLabOn, lyricsCache, matchPhrasesToSynced, mbFetch, mbNorm, medianNum, party, pinOk, players, primaryArtist, probeDurationSec, pruneMemories, publicSong, pushCollections, queueJobs, requirePin, runAlbumFill, runAudioWorker, runBgWorker, runVideoWorker, saveTrashMeta, saveUqSettings, saveVideoSpecs, songFileKind, songHealth, songSpec, songUltPath, studioProjectPath, studioSlug, trashFolders, trashMove, videoJobs, videoSpecs, ytRef, ytSearch } = d;

app.get('/api/library', (_req, res) => {
  res.json({ songs: library.songs.map(publicSong), scanning: library.scanning, scannedAt: library.lastScan });
});
app.get('/api/library/feat-scan', (_req, res) => {
  const standalone = new Set<string>();
  for (const s of library.songs) {
    if (!FEAT_RE.test(s.artist.trim())) standalone.add(s.artist.trim().toLowerCase());
  }
  const proposals: { songId: string; title: string; artist: string; base: string; feat: string }[] = [];
  for (const s of library.songs) {
    const m = FEAT_RE.exec(s.artist.trim());
    if (!m) continue;
    const base = m[1].trim();
    const feat = m[2].trim();
    if (base && feat && standalone.has(base.toLowerCase())) {
      proposals.push({ songId: s.id, title: s.title, artist: s.artist, base, feat });
    }
  }
  res.json({ proposals });
});
app.get('/api/library/:id', (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const { noteCount, ...rest } = song;
  res.json({
    ...rest,
    difficulty: noteCount ? Math.min(5, Math.round(noteCount / 120)) : null,
    videoSpec: videoSpecs.get(song.id) ?? null,
    // lyrics included in detail view only
  });
});
app.put('/api/library/:id', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const updates: Record<string, string> = {};
  for (const tag of EDITABLE_TAGS) {
    const v = body[tag.toLowerCase()] ?? body[tag];
    if (typeof v === 'string') updates[tag] = v.trim();
  }
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'no editable fields provided' });
  }
  const before = library.song(req.params.id);
  if (!updateUltTags(ultPath, updates)) {
    return res.status(500).json({ error: 'failed to write file' });
  }
  if (updates.VIDEO !== undefined) {
    if (updates.VIDEO === '') {
      if (before?.videoRef) { videoSpecs.set(req.params.id, before.videoRef); saveVideoSpecs(); }
    } else {
      videoSpecs.delete(req.params.id); saveVideoSpecs();
    }
  }
  library.scan();
  broadcastParty();
  res.json({ ok: true, song: publicSong(library.song(req.params.id) ?? null) });
});
app.get('/api/library/:id/chart', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  res.set('Cache-Control', 'no-cache');
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    // Probe the real audio duration so the parser can disambiguate #BPM values
    // (raw ULT x4 vs already-real) by which lands the chart end closest.
    const audioPath = s?.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
    const durationS = probed ?? (s?.lengthMs ? s.lengthMs / 1000 : undefined);
    const parsed = importer.parseUltToStructured(rawTxt, { durationS });
    const h = parsed.headers;
    res.json({
      meta: {
        artist: h['ARTIST'] ?? '',
        title: h['TITLE'] ?? '',
        album: h['ALBUM'] ?? '',
        year: h['YEAR'] ?? '',
        genre: h['GENRE'] ?? '',
        language: h['LANGUAGE'] ?? '',
        edition: h['EDITION'] ?? '',
        tags: h['TAGS'] ?? '',
        creator: h['CREATOR'] ?? '',
        comment: h['COMMENT'] ?? '',
      },
      bpm: parsed.bpm,
      gapMs: parsed.gapMs,
      videoGapS: Number.isFinite(parseFloat((h['VIDEOGAP'] ?? '').replace(',', '.')))
        ? parseFloat((h['VIDEOGAP'] ?? '').replace(',', '.'))
        : 0,
      duet: parsed.duet,
      duetP1: parsed.duetP1,
      duetP2: parsed.duetP2,
      phrases: parsed.phrases,
      rawTxt,
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.put('/api/library/:id/chart', (req, res) => {
  const ultPath = songUltPath(req.params.id);
  if (!ultPath) return res.status(404).json({ error: 'not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const buf = fs.readFileSync(ultPath);
    const hadBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const originalTxt = decodeUlt(buf);
    backupOriginal(ultPath);

    let nextTxt: string;
    if (typeof b.rawTxt === 'string' && b.rawTxt.trim()) {
      nextTxt = b.rawTxt.replace(/\r\n/g, '\n');
      if (!nextTxt.endsWith('\n')) nextTxt += '\n';
    } else if (Array.isArray(b.phrases)) {
      const duet = !!b.duet;
      let phrases = b.phrases as importer.ChartPhrase[];
      if (duet && phrases.length > 1 && !phrases.some(p => p.part === 2 || p.part === 'both')) {
        phrases = importer.smartAutoAssignDuet(phrases, Number(b.bpm) || 120, Number(b.gapMs) || 0);
      }
      nextTxt = importer.mergeEditableUlt(originalTxt, {
        meta: (b.meta && typeof b.meta === 'object' ? b.meta : {}) as Record<string, string>,
        bpm: Number(b.bpm) || 120,
        gapMs: Number(b.gapMs) || 0,
        duet,
        duetP1: typeof b.duetP1 === 'string' ? b.duetP1 : undefined,
        duetP2: typeof b.duetP2 === 'string' ? b.duetP2 : undefined,
        phrases,
        videoGapS: Number.isFinite(Number(b.videoGapS)) ? Number(b.videoGapS) : undefined,
      });
    } else {
      return res.status(400).json({ error: 'phrases or rawTxt required' });
    }

    fs.writeFileSync(ultPath, (hadBom ? '\uFEFF' : '') + nextTxt, 'utf8');
    songHealth.markReviewed(req.params.id);
    lyricsCache.delete(String(req.params.id));
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [req.params.id] });
    res.json({ ok: true, song: publicSong(library.song(req.params.id) ?? null) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/analyze-lyrics', async (req, res) => {
  const s = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!s || !ultPath) return res.status(404).json({ error: 'not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const text = String(b.text ?? '');
  if (!text.trim()) return res.status(400).json({ error: 'lyrics text required' });
  const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  const durationS = (s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200;
  try {
    if (/^\s*#TITLE:/im.test(text) || /^[:*F]\s+-?\d+\s+\d+\s+-?\d+/m.test(text)) {
      const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
      const parsed = importer.parseUltToStructured(text, { durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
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
      bpm: b.bpm ? Number(b.bpm) : undefined,
      gapMs: b.gapMs !== undefined && b.gapMs !== '' ? Number(b.gapMs) : undefined,
      durationS,
      audioPath: audioPath && fs.existsSync(audioPath) ? audioPath : null,
      duet: !!b.duet,
    });
    res.json(chart);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/auto-chart', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'not found' });
  const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  if (!audioPath || !fs.existsSync(audioPath)) return res.status(400).json({ error: 'song has no audio file' });
  // Registered as a native tray job — long pipeline, cancellable between stages.
  const job = newStudioJob('auto-chart', `Auto-chart — ${s.artist} — ${s.title}`, { songId: s.id });
  try {
    patchJob(job, { status: 'running', detail: 'fetching lyrics' });
    const durationS = (s.lengthMs ?? s.estLengthMs)
      ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000)
      : Math.round((await probeDurationSec(audioPath)) ?? 200);
    const auto = await importer.fetchAutoLyrics({
      artist: s.artist, title: s.title, album: s.album ?? '', durationS,
      url: s.youtubeId ? `https://www.youtube.com/watch?v=${s.youtubeId}` : '',
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    if (jobCancelled(job)) { patchJob(job, { status: 'cancelled' }); return res.status(409).json({ error: 'cancelled' }); }
    patchJob(job, { detail: 'analysing tempo + pitch' });
    const chart = await importer.buildStructuredChart({
      lines: auto.lines,
      source: auto.source === 'none' ? 'blank' : auto.source,
      synced: auto.synced,
      durationS,
      audioPath,
      duet: !!s.duet,
    });
    if (jobCancelled(job)) { patchJob(job, { status: 'cancelled' }); return res.status(409).json({ error: 'cancelled' }); }
    patchJob(job, { detail: 'writing draft' });
    // Dedupe project names — repeated runs suffix " (auto) 2", " 3", …
    const baseName = `${s.artist} - ${s.title} (auto)`;
    let name = baseName, id = '', filePath: string | null = null;
    for (let i = 0; i < 20; i++) {
      const candId = `auto-drafts/${studioSlug(name)}`;
      const cand = studioProjectPath(candId);
      if (cand && !fs.existsSync(cand)) { id = candId; filePath = cand; break; }
      name = `${baseName} ${i + 2}`;
    }
    if (!filePath || !id) { patchJob(job, { status: 'failed', error: 'could not allocate a project name' }); return res.status(409).json({ error: 'could not allocate a project name' }); }
    const proj: StudioProject = {
      v: 1, name, folder: 'Auto drafts', songId: s.id,
      bpm: chart.bpm, gapMs: chart.gapMs,
      duet: !!s.duet, duetP1: 'P1', duetP2: 'P2',
      meta: {
        ARTIST: s.artist, TITLE: s.title, ALBUM: s.album ?? '',
        COMMENT: `Auto-chart draft — source: ${chart.source}${chart.synced ? ' (synced)' : ''}${chart.pitchAnalyzed ? ' + pitch analysis' : ''}`,
      },
      phrases: chart.phrases,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    writeJsonAtomic(filePath, proj, 1);
    const notes = chart.phrases.flatMap(p => p.notes);
    patchJob(job, { status: 'done', pct: 100, detail: undefined });
    res.json({
      ok: true, id, name,
      source: chart.source, synced: chart.synced, pitchAnalyzed: chart.pitchAnalyzed,
      noteCount: notes.length,
      lowConf: notes.filter(n => (n.confidence ?? 1) < 0.65).length,
    });
  } catch (e) {
    patchJob(job, { status: 'failed', error: (e as Error).message });
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/auto-gap', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probedDur = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probedDur ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
    const bpm = parsed.bpm || 120;
    const spb = 60 / (bpm * 16);
    const allNotes = parsed.phrases.flatMap(p => p.notes).sort((a, b) => a.start - b.start);
    const firstBeat = allNotes[0]?.start ?? 0;
    const lastEndBeat = allNotes.length ? Math.max(...allNotes.map(n => n.start + n.duration)) : firstBeat;

    const currentGapMs = Math.round(parsed.gapMs || 0);
    const currentFirstS = currentGapMs / 1000 + firstBeat * spb;
    const currentEndS = currentGapMs / 1000 + lastEndBeat * spb;
    const chartSpanS = Math.max(0, currentEndS - currentFirstS);

    const durationS = probedDur ?? ((s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200);

    const auto = await importer.fetchAutoLyrics({
      artist: s.artist,
      title: s.title,
      album: s.album,
      durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });

    const syncedLines = auto.synced
      ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1)
      : [];
    const matched = syncedLines.length ? matchPhrasesToSynced(parsed.phrases, syncedLines) : [];

    // 1. Best case: >= 3 text-matched lines across the song -> robust Theil-Sen regression for exact BPM + GAP!
    if (matched.length >= 3) {
      const slopes: number[] = [];
      for (let i = 0; i < matched.length; i++) {
        for (let j = i + 1; j < matched.length; j++) {
          const dBeat = matched[j].beat - matched[i].beat;
          const dRef = matched[j].refS - matched[i].refS;
          if (dBeat >= 80 && dRef >= 12) {
            slopes.push(dRef / dBeat); // seconds per beat
          }
        }
      }
      let suggestedBpm = bpm;
      let bpmIssue: 'too-fast' | 'too-slow' | null = null;
      let speedReason = '';

      if (slopes.length >= 2) {
        const medSpb = medianNum(slopes);
        const exactBpm = 60 / (medSpb * 16);
        const relDiff = Math.abs(exactBpm - bpm) / bpm;
        if (relDiff >= 0.018 && exactBpm >= 40 && exactBpm <= 280) {
          // Snap to exact half/double if within 2.5%
          if (Math.abs(exactBpm - bpm / 2) / (bpm / 2) < 0.025) {
            suggestedBpm = Math.round((bpm / 2) * 100) / 100;
          } else if (Math.abs(exactBpm - bpm * 2) / (bpm * 2) < 0.025) {
            suggestedBpm = Math.round((bpm * 2) * 100) / 100;
          } else {
            suggestedBpm = Math.round(exactBpm * 100) / 100;
          }
          bpmIssue = suggestedBpm < bpm ? 'too-fast' : 'too-slow';
          const pct = Math.round(Math.abs(bpm / suggestedBpm - 1) * 100);
          speedReason = bpmIssue === 'too-fast'
            ? `Matched ${matched.length} lines: lyrics are running ~${pct}% too fast. Adjusting BPM ${bpm} → ${suggestedBpm} locks them to the vocals.`
            : `Matched ${matched.length} lines: lyrics are running ~${pct}% too slow. Adjusting BPM ${bpm} → ${suggestedBpm} locks them to the vocals.`;
        }
      }

      const effSpb = 60 / (suggestedBpm * 16);
      const gapEstimates = matched.map(m => (m.refS - m.beat * effSpb) * 1000);
      const suggestedGapMs = Math.max(0, Math.round(medianNum(gapEstimates)));
      const deltaMs = suggestedGapMs - currentGapMs;
      const firstM = matched[0];

      return res.json({
        ok: true,
        found: true,
        source: `${auto.source} (${matched.length} lines matched)`,
        matchedCount: matched.length,
        currentGapMs,
        suggestedGapMs,
        deltaMs,
        currentBpm: bpm,
        suggestedBpm,
        bpmIssue,
        speedReason: speedReason || undefined,
        firstLyricS: Math.round(firstM.refS * 100) / 100,
        firstLyricText: firstM.text,
        message: speedReason
          ? speedReason
          : Math.abs(deltaMs) < 300
            ? `Matched ${matched.length} lines — timing & speed are already spot-on (within ${Math.abs(deltaMs)}ms)!`
            : `Matched ${matched.length} lines (e.g. "${firstM.text}" at ${firstM.refS.toFixed(1)}s). Shifting #GAP by ${deltaMs > 0 ? '+' : ''}${(deltaMs / 1000).toFixed(1)}s fixes the sync.`,
      });
    }

    // 2. Fallback: 1–2 matched lines or first synced line for #GAP only
    if (matched.length >= 1 || syncedLines.length >= 1) {
      const anchor = matched[0]
        ? { beat: matched[0].beat, refS: matched[0].refS, text: matched[0].text }
        : { beat: firstBeat, refS: syncedLines[0].startS!, text: syncedLines[0].text };
      const suggestedGapMs = Math.max(0, Math.round((anchor.refS - anchor.beat * spb) * 1000));
      const deltaMs = suggestedGapMs - currentGapMs;
      return res.json({
        ok: true,
        found: true,
        source: auto.source,
        matchedCount: matched.length,
        currentGapMs,
        suggestedGapMs,
        deltaMs,
        currentBpm: bpm,
        suggestedBpm: bpm,
        bpmIssue: null,
        firstLyricS: Math.round(anchor.refS * 100) / 100,
        firstLyricText: anchor.text,
        message: Math.abs(deltaMs) < 300
          ? `Start timing looks close (within ${Math.abs(deltaMs)}ms of ${auto.source}).`
          : `Shifting #GAP by ${deltaMs > 0 ? '+' : ''}${(deltaMs / 1000).toFixed(1)}s aligns "${anchor.text}" to ${anchor.refS.toFixed(1)}s.`,
      });
    }

    // 3. No online synced lyrics: check audio length for obvious 2x too-fast / too-slow BPM bugs
    if (probedDur && probedDur >= 45 && chartSpanS >= 15) {
      if (currentEndS < probedDur * 0.56) {
        const halfBpm = Math.max(40, Math.round((bpm / 2) * 100) / 100);
        return res.json({
          ok: true,
          found: true,
          source: 'audio length check',
          currentGapMs,
          suggestedGapMs: currentGapMs,
          deltaMs: 0,
          currentBpm: bpm,
          suggestedBpm: halfBpm,
          bpmIssue: 'too-fast',
          firstLyricS: Math.round(currentFirstS * 100) / 100,
          firstLyricText: parsed.phrases[0]?.notes.map(n => n.text).join('').trim() || '',
          speedReason: `Lyrics finish at ${Math.round(currentEndS)}s on a ${Math.round(probedDur)}s track — ~2× too fast! Halving BPM (${bpm} → ${halfBpm}) slows them to match.`,
          message: `Lyrics finish way too early (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s audio). Halving BPM to ${halfBpm} fixes the speed.`,
        });
      }
      if (currentEndS > probedDur + 12) {
        const usableSpan = Math.max(20, probedDur - currentFirstS - 4);
        const ratio = chartSpanS / usableSpan;
        const fitBpm = ratio >= 1.7 && ratio <= 2.35
          ? Math.min(280, Math.round((bpm * 2) * 100) / 100)
          : Math.min(280, Math.max(40, Math.round((bpm * ratio) * 100) / 100));
        return res.json({
          ok: true,
          found: true,
          source: 'audio length check',
          currentGapMs,
          suggestedGapMs: currentGapMs,
          deltaMs: 0,
          currentBpm: bpm,
          suggestedBpm: fitBpm,
          bpmIssue: 'too-slow',
          firstLyricS: Math.round(currentFirstS * 100) / 100,
          firstLyricText: parsed.phrases[0]?.notes.map(n => n.text).join('').trim() || '',
          speedReason: `Lyrics run past the audio end (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s). Adjusting BPM (${bpm} → ${fitBpm}) fits them in.`,
          message: `Lyrics run past the audio end (${Math.round(currentEndS)}s vs ${Math.round(probedDur)}s). Adjusting BPM to ${fitBpm} fits them in.`,
        });
      }
    }

    return res.json({
      found: false,
      currentGapMs,
      currentBpm: bpm,
      currentFirstS: Math.round(currentFirstS * 100) / 100,
      message: 'No synced lyrics found online — use the 2-Point Lock below (mark 1st lyric & last lyric) to fix both start time and speed!',
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/chart-fix', requirePin, async (req, res) => {
  const ultPath = songUltPath(String(req.params.id));
  const s = library.song(String(req.params.id));
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const op = String(b.op ?? '');
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probed = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });

    let bpm = parsed.bpm || 120;
    let gapMs = parsed.gapMs || 0;
    let phrases = parsed.phrases;
    let message = '';
    let touchedTiming = false;

    if (op === 'set-timing') {
      if (typeof b.bpm === 'number' && b.bpm > 0) bpm = b.bpm;
      if (typeof b.gapMs === 'number' && b.gapMs >= 0) gapMs = Math.round(b.gapMs);
      message = `BPM ${bpm} · GAP ${gapMs}ms applied`;
      touchedTiming = true;
    } else if (op === 'normalize-bpm') {
      const plan = normalizeBpmPlan(bpm);
      if (!plan) return res.json({ ok: true, applied: false, message: `BPM ${Math.round(bpm)} already inside 70–180` });
      phrases = rescaleBeats(phrases, plan.k);
      bpm = plan.bpm;
      message = `BPM normalized ${parsed.bpm} → ${plan.bpm} (${plan.steps.join(' then ')}, timing preserved)`;
      touchedTiming = true;
    } else if (op === 'auto-fix') {
      const { phrases: fixed, stats } = autoFixPhrases(phrases);
      const summary = autoFixSummary(stats);
      if (!summary) return res.json({ ok: true, applied: false, message: 'Nothing to fix — chart looks clean' });
      phrases = fixed;
      message = summary;
    } else if (op === 'censor') {
      const { phrases: clean, count } = censorPhrases(phrases);
      if (!count) return res.json({ ok: true, applied: false, message: 'No explicit words found' });
      phrases = clean;
      message = `Masked ${count} explicit word${count === 1 ? '' : 's'} (timings untouched)`;
    } else {
      return res.status(400).json({ error: `unknown op '${op}'` });
    }

    const buf = fs.readFileSync(ultPath);
    const hadBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    backupOriginal(ultPath);
    const nextTxt = importer.mergeEditableUlt(rawTxt, {
      meta: {},
      bpm, gapMs,
      duet: parsed.duet,
      duetP1: parsed.duetP1,
      duetP2: parsed.duetP2,
      phrases,
    });
    fs.writeFileSync(ultPath, (hadBom ? '\uFEFF' : '') + nextTxt, 'utf8');
    if (touchedTiming) songHealth.markReviewed(String(req.params.id));
    lyricsCache.delete(String(req.params.id));
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [req.params.id] });
    res.json({ ok: true, applied: true, message, health: songHealth.detail(s) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/resync-lrclib', async (req, res) => {
  const ultPath = songUltPath(req.params.id);
  const s = library.song(req.params.id);
  if (!ultPath || !s) return res.status(404).json({ error: 'song not found' });
  try {
    const rawTxt = decodeUlt(fs.readFileSync(ultPath));
    const audioFullPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
    const probedDur = audioFullPath && fs.existsSync(audioFullPath) ? await probeDurationSec(audioFullPath) : null;
    const parsed = importer.parseUltToStructured(rawTxt, { durationS: probedDur ?? (s.lengthMs ? s.lengthMs / 1000 : undefined) });
    const durationS = probedDur ?? ((s.lengthMs ?? s.estLengthMs) ? Math.round((s.lengthMs ?? s.estLengthMs)! / 1000) : 200);

    const auto = await importer.fetchAutoLyrics({
      artist: s.artist,
      title: s.title,
      album: s.album,
      durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    const syncedLines = auto.synced
      ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1)
      : [];
    if (syncedLines.length < 3) {
      return res.status(404).json({ error: 'No synced LRCLIB lyrics found for this song.' });
    }

    // Wide band: the parser already disambiguates raw-vs-real #BPM by audio
    // duration, so legit outliers (half-time ~58 BPM charts etc.) are trusted.
    const bpm = parsed.bpm && parsed.bpm >= 40 && parsed.bpm <= 300 ? parsed.bpm : 120;
    const spb = 60 / (bpm * 16);
    const firstS = syncedLines[0].startS!;
    const gapMs = Math.max(0, Math.round(firstS * 1000));

    // Match each existing phrase to a synced line and reposition its notes cleanly while keeping pitches & duet parts!
    const matches = matchPhrasesToSynced(parsed.phrases, syncedLines);
    const byIdx = new Map(matches.map(m => [m.phraseIdx, m]));

    if (matches.length >= Math.max(3, Math.floor(parsed.phrases.length * 0.35))) {
      // Interpolate unmatched phrases between matched neighbours
      const updated = parsed.phrases.map((ph, idx) => {
        if (!ph.notes.length) return ph;
        let targetStartS: number | null = byIdx.get(idx)?.refS ?? null;
        if (targetStartS == null) {
          const prevM = [...matches].reverse().find(m => m.phraseIdx < idx);
          const nextM = matches.find(m => m.phraseIdx > idx);
          if (prevM && nextM) {
            const frac = (idx - prevM.phraseIdx) / (nextM.phraseIdx - prevM.phraseIdx);
            targetStartS = prevM.refS + frac * (nextM.refS - prevM.refS);
          } else if (prevM) {
            targetStartS = prevM.refS + (idx - prevM.phraseIdx) * 3.2;
          } else if (nextM) {
            targetStartS = Math.max(0, nextM.refS - (nextM.phraseIdx - idx) * 3.2);
          }
        }
        if (targetStartS == null) return ph;
        const oldStartBeat = ph.notes[0].start;
        const newStartBeat = Math.max(0, Math.round((targetStartS - gapMs / 1000) / spb));
        const shift = newStartBeat - oldStartBeat;
        return {
          ...ph,
          notes: ph.notes.map(n => ({ ...n, start: Math.max(0, n.start + shift) })),
        };
      });
      return res.json({
        ok: true,
        source: auto.source,
        bpm,
        gapMs,
        matchedCount: matches.length,
        totalCount: parsed.phrases.length,
        phrases: updated,
      });
    }

    // If chart text differed too much, rebuild clean synced phrases directly from LRCLIB + audio pitch scan
    const rebuilt = await importer.buildStructuredChart({
      lines: syncedLines,
      source: 'lrclib-synced',
      synced: true,
      bpm,
      gapMs,
      durationS,
      audioPath: audioFullPath && fs.existsSync(audioFullPath) ? audioFullPath : null,
      duet: parsed.duet,
    });
    return res.json({
      ok: true,
      source: `${auto.source} (rebuilt)`,
      bpm: rebuilt.bpm,
      gapMs: rebuilt.gapMs,
      matchedCount: rebuilt.phrases.length,
      totalCount: rebuilt.phrases.length,
      phrases: rebuilt.phrases,
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.get('/api/library/:id/audio-info', async (req, res) => {
  const s = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const currentFile = s.audio || null;
  const fullPath = currentFile ? path.join(dir, currentFile) : null;
  const exists = !!(fullPath && fs.existsSync(fullPath));
  let sizeBytes: number | null = null;
  let durationS: number | null = (s.lengthMs ?? s.estLengthMs) ? Math.round(((s.lengthMs ?? s.estLengthMs)! / 1000) * 10) / 10 : null;
  if (exists && fullPath) {
    try { sizeBytes = fs.statSync(fullPath).size; } catch { /* ignore */ }
    const probed = await probeDurationSec(fullPath);
    if (probed) durationS = probed;
  }
  let folderFiles: string[] = [];
  try {
    folderFiles = fs.readdirSync(dir)
      .filter(f => AUDIO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
  } catch { /* ignore */ }
  res.json({
    currentFile,
    exists,
    sizeBytes,
    durationS,
    hasVideo: !!(s.hasVideo && s.video),
    videoFile: s.video || null,
    folderFiles,
  });
});
app.post('/api/library/:id/audio/youtube', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const b = (req.body ?? {}) as { url?: string; query?: string };
  const rawUrl = String(b.url ?? '').trim();
  const rawQuery = String(b.query ?? '').trim();

  let target: string;
  if (/^https?:\/\//i.test(rawUrl)) {
    target = rawUrl;
  } else if (/^[A-Za-z0-9_-]{11}$/.test(rawUrl)) {
    target = `https://www.youtube.com/watch?v=${rawUrl}`;
  } else if (rawQuery) {
    target = `ytsearch1:${rawQuery}`;
  } else {
    target = `ytsearch1:${primaryArtist(s.artist)} ${s.title} audio`;
  }

  const dir = path.dirname(ultPath);
  const safeBase = fileSafe(`${s.artist} - ${s.title}`) || 'song';
  const outBase = path.join(dir, `${safeBase}-fixed-${Date.now().toString(36)}`);
  try {
    const got = await ytdlpAudio(target, outBase, undefined, AbortSignal.timeout(180_000));
    if (!got || !fs.existsSync(got)) {
      return res.status(502).json({ error: 'Could not download audio from YouTube. Check the link or try another search.' });
    }
    const file = path.basename(got);
    const updated = applyAudioTagAndRescan(s.id, ultPath, file);
    res.json({ ok: true, file, song: updated });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/audio/upload', requirePin, express.raw({ type: '*/*', limit: '45mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 1024) {
    return res.status(400).json({ error: 'Uploaded audio file is empty or too small' });
  }
  const sniffed = sniffBytes(buf);
  if (sniffed.kind !== 'audio' && sniffed.kind !== 'unknown') {
    return res.status(415).json({ error: `Uploaded bytes look like ${sniffed.mime}, not audio` });
  }
  const origName = path.basename(String(req.query.name ?? 'audio.mp3'));
  const extRaw = path.extname(origName).toLowerCase();
  const ext = sniffed.ext && AUDIO_EXTS.has(sniffed.ext) ? sniffed.ext
    : AUDIO_EXTS.has(extRaw) ? extRaw : '.mp3';
  const baseName = fileSafe(path.basename(origName, extRaw)) || fileSafe(`${s.artist} - ${s.title}`) || 'audio';
  const file = `${baseName}${ext}`;
  const dest = path.join(path.dirname(ultPath), file);
  try {
    fs.writeFileSync(dest, buf);
    const updated = applyAudioTagAndRescan(s.id, ultPath, file);
    res.json({ ok: true, file, song: updated });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.get('/api/library/:id/files', (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  try {
    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => {
        const st = fs.statSync(path.join(dir, e.name));
        return { name: e.name, size: st.size, mtimeMs: st.mtimeMs, kind: songFileKind(e.name) };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    res.json({
      dir: path.basename(dir),
      files,
      tags: { mp3: s.audio, cover: s.cover, video: s.video, background: s.background },
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.get('/api/library/:id/files/:name', (req, res) => {
  const ultPath = songUltPath(String(req.params.id));
  if (!ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const name = String(req.params.name);
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.status(404).json({ error: 'file not found' });
  }
  streamFile(req, res, file);
});
app.post('/api/library/:id/files', requirePin, express.raw({ type: '*/*', limit: '120mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'empty upload' });
  const sniffed = sniffBytes(buf);
  if (sniffed.kind === 'markup') {
    return res.status(415).json({ error: `${sniffed.mime} uploads are not allowed — markup can run scripts when served back` });
  }
  let name = path.basename(String(req.query.name ?? 'asset.bin')).replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim();
  if (!name || name.startsWith('.')) return res.status(400).json({ error: 'bad file name' });
  const dir = path.dirname(ultPath);
  // Never clobber the chart file; de-dupe other collisions.
  if (/\.(txt|ult)$/i.test(name)) name = `${name}.asset`;
  let final = name, i = 2;
  while (fs.existsSync(path.join(dir, final))) {
    const ext = path.extname(name);
    final = `${path.basename(name, ext)}-${i++}${ext}`;
  }
  try {
    fs.writeFileSync(path.join(dir, final), buf);
    if (songFileKind(final) !== 'other') library.scan();
    res.json({ ok: true, file: final, kind: songFileKind(final) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/files/tag', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const file = path.basename(String(req.body?.file ?? ''));
  const tag = String(req.body?.tag ?? '').toUpperCase();
  if (!['COVER', 'BACKGROUND', 'VIDEO', 'MP3'].includes(tag)) return res.status(400).json({ error: 'bad tag' });
  const dir = path.dirname(ultPath);
  if (!file || file === '.' || file === '..' || !fs.existsSync(path.join(dir, file))) {
    return res.status(400).json({ error: 'file not found in song folder' });
  }
  if (!updateUltTags(ultPath, { [tag]: file })) return res.status(500).json({ error: 'tag write failed' });
  library.scan();
  res.json({ ok: true, song: library.song(s.id) });
});
app.delete('/api/library/:id/files/:name', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const name = path.basename(String(req.params.name));
  if (!name || /\.(txt|ult)$/i.test(name)) return res.status(400).json({ error: 'chart files cannot be deleted here' });
  const fp = path.join(path.dirname(ultPath), name);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'file not found' });
  try {
    const folder = trashMove(fp, `file-${path.basename(path.dirname(ultPath))}-${name}`);
    state.trashMeta[folder] = { kind: 'file', title: name, artist: `${s.artist} — ${s.title}`, dir: path.dirname(s.id), name, deletedAt: Date.now() };
    saveTrashMeta();
  } catch (e) {
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  library.scan();
  res.json({ ok: true });
});
app.post('/api/library/:id/audio/from-video', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const vidPath = s.hasVideo && s.video ? path.join(dir, s.video) : null;
  if (!vidPath || !fs.existsSync(vidPath)) {
    return res.status(400).json({ error: 'This song does not have a downloaded local music video.' });
  }
  const safeBase = fileSafe(`${s.artist} - ${s.title}`) || 'song';
  const file = `${safeBase}-from-video.mp3`;
  const dest = path.join(dir, file);
  const ok = await new Promise<boolean>(resolve => {
    const child = spawn('ffmpeg', ['-y', '-v', 'error', '-i', vidPath, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', dest]);
    child.on('close', code => resolve(code === 0 && fs.existsSync(dest)));
    child.on('error', () => resolve(false));
    setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 120_000).unref();
  });
  if (!ok) return res.status(500).json({ error: 'ffmpeg could not extract audio from the video.' });
  const updated = applyAudioTagAndRescan(s.id, ultPath, file);
  res.json({ ok: true, file, song: updated });
});
app.post('/api/library/:id/audio/select', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const file = path.basename(String(req.body?.file ?? '').trim());
  if (!file || !AUDIO_EXTS.has(path.extname(file).toLowerCase())) {
    return res.status(400).json({ error: 'Invalid audio file name' });
  }
  const dest = path.join(path.dirname(ultPath), file);
  if (!fs.existsSync(dest)) return res.status(404).json({ error: 'Audio file not found in song folder' });
  const updated = applyAudioTagAndRescan(s.id, ultPath, file);
  res.json({ ok: true, file, song: updated });
});
app.get('/api/library-videos', (_req, res) => {
  const noVideo = library.songs.filter(s => !s.hasVideo);
  const fetchable = fetchableVideos();
  res.json({
    total: library.songs.length,
    withVideo: library.songs.length - noVideo.length,
    fetchable: fetchable.map(s => ({ id: s.id, artist: s.artist, title: s.title, ytid: s.youtubeId })),
    noRef: noVideo.length - fetchable.length,
    disabled: library.songs.filter(s => !s.videoRef && videoSpecs.has(s.id)).length,
    jobs: [...videoJobs.values()],
  });
});
app.post('/api/library-videos/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const targets = fetchableVideos().filter(s => !ids || ids.includes(s.id));
  for (const s of targets) {
    videoJobs.set(s.id, {
      songId: s.id, artist: s.artist, title: s.title,
      ytid: s.youtubeId!, status: 'queued',
    });
  }
  void runVideoWorker();
  res.json({ ok: true, queued: targets.length });
});
app.get('/api/library-audio', (_req, res) => {
  res.json({
    missing: library.songs.filter(s => !s.hasAudio).map(s => ({ id: s.id, artist: s.artist, title: s.title })),
    jobs: [...audioJobs.values()],
  });
});
app.get('/api/library-health', (req, res) => {
  res.json(songHealth.summary(library, req.query.all === '1'));
});
app.post('/api/library/:id/timing-review', (req, res) => {
  const song = library.song(req.params.id);
  if (!song) return res.status(404).json({ error: 'not found' });
  const reviewed = req.body?.reviewed !== false;
  songHealth.markReviewed(song.id, reviewed);
  res.json({ ok: true, health: songHealth.detail(song) });
});
app.post('/api/library-audio/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const queued = queueJobs(audioJobs, library.songs.filter(s => !s.hasAudio && (!ids || ids.includes(s.id))));
  void runAudioWorker();
  res.json({ ok: true, queued });
});
app.get('/api/library-backgrounds', (_req, res) => {
  const missing = library.songs.filter(s => !s.hasBackground);
  res.json({ total: library.songs.length, withBackground: library.songs.length - missing.length, missing: missing.length, jobs: [...bgJobs.values()] });
});
app.post('/api/library-backgrounds/fetch', requirePin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : null;
  const queued = queueJobs(bgJobs, library.songs.filter(s => !s.hasBackground && (!ids || ids.includes(s.id))));
  void runBgWorker();
  res.json({ ok: true, queued });
});
app.post('/api/library-orphans/delete', requirePin, (req, res) => {
  const dir = String(req.body?.dir ?? '');
  const root = path.resolve(config.songsDir);
  const abs = path.resolve(root, dir);
  const orphan = songHealth.orphans.find(o => o.dir === dir);
  if (!orphan || !abs.startsWith(root + path.sep)) return res.status(404).json({ error: 'not an orphan folder' });
  try {
    const folder = trashMove(abs, `orphan-${path.basename(abs)}`);
    state.trashMeta[folder] = { kind: 'orphan', title: path.basename(abs), artist: `orphan folder · ${orphan.files.length} file${orphan.files.length === 1 ? '' : 's'}`, dir, deletedAt: Date.now() };
    saveTrashMeta();
    library.scan();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
// ---- file-manager folder organization -----------------------------------
// The scanner already recurses, so songs can live in any subfolder layout.
// These routes expose the physical tree and safe folder operations for the
// Studio media manager. Tree nodes are organizational folders only — a folder
// that directly holds chart files IS a song folder and shows up in the
// parent's song listing instead.

interface FolderNode { name: string; path: string; songs: number; children: FolderNode[] }

const FOLDER_IGNORED = new Set(['.git', '.gitignore', '.idea', '_temp', 'node_modules']);

function libraryFolderTree(): { root: string; tree: FolderNode } {
  const rootAbs = path.resolve(config.songsDir);
  // song folders from the scan — s.path is '/rel/dir' or '/' at the root
  const songDirs = new Map<string, number>(); // parent rel folder → song count
  const songFolderRels = new Set<string>();
  for (const s of library.songs) {
    const rel = s.path.replace(/^\//, '');
    songFolderRels.add(rel);
    const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    songDirs.set(parent, (songDirs.get(parent) ?? 0) + 1);
  }
  const walk = (abs: string, rel: string, name: string): FolderNode => {
    const node: FolderNode = { name, path: rel, songs: songDirs.get(rel) ?? 0, children: [] };
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return node; }
    for (const e of entries) {
      if (!e.isDirectory() || FOLDER_IGNORED.has(e.name) || e.name.startsWith('.')) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (songFolderRels.has(childRel)) continue; // song folders are items, not tree nodes
      node.children.push(walk(path.join(abs, e.name), childRel, e.name));
    }
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    return node;
  };
  return { root: path.basename(rootAbs) || 'Songs', tree: walk(rootAbs, '', path.basename(rootAbs) || 'Songs') };
}

/** Resolve a client-supplied relative folder path inside songsDir — null when
 *  it escapes the root or carries illegal segments. '' is the root itself. */
function folderAbs(rel: unknown): string | null {
  const relStr = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (relStr !== '' && relStr.split('/').some(p => !p || p === '.' || p === '..' || p.includes('\\'))) return null;
  const abs = relStr ? path.resolve(config.songsDir, relStr) : path.resolve(config.songsDir);
  const root = path.resolve(config.songsDir);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

app.get('/api/library-folders', (_req, res) => {
  try { res.json(libraryFolderTree()); }
  catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

app.post('/api/library-folders', requirePin, (req, res) => {
  const abs = folderAbs(req.body?.path);
  if (!abs) return res.status(400).json({ error: 'invalid folder path' });
  try {
    fs.mkdirSync(abs, { recursive: true });
    res.json({ ok: true, ...libraryFolderTree() });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

app.post('/api/library-folders/rename', requirePin, (req, res) => {
  const abs = folderAbs(req.body?.path);
  const name = String(req.body?.name ?? '').trim();
  if (!abs || abs === path.resolve(config.songsDir)) return res.status(400).json({ error: 'invalid folder' });
  if (!name || /[/\\]/.test(name) || name.startsWith('.')) return res.status(400).json({ error: 'invalid name' });
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'folder not found' });
  const dest = path.join(path.dirname(abs), name);
  if (fs.existsSync(dest)) return res.status(409).json({ error: 'a folder with that name already exists' });
  try {
    fs.renameSync(abs, dest);
    library.scan(); broadcastParty();
    io.emit('library:updated', {});
    res.json({ ok: true, ...libraryFolderTree() });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

app.delete('/api/library-folders', requirePin, (req, res) => {
  const abs = folderAbs(req.body?.path ?? req.query.path);
  if (!abs || abs === path.resolve(config.songsDir)) return res.status(400).json({ error: 'invalid folder' });
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'folder not found' });
  // refuse when any chart file lives below — moving songs is the move route's job
  const rootAbs = path.resolve(config.songsDir);
  const rel = path.relative(rootAbs, abs).split(path.sep).join('/');
  const hasSongs = library.songs.some(s => {
    const sr = s.path.replace(/^\//, '');
    return sr === rel || sr.startsWith(rel + '/');
  });
  if (hasSongs) return res.status(409).json({ error: 'folder contains songs — move them out first' });
  try {
    const folder = trashMove(abs, `folder-${path.basename(abs)}`);
    state.trashMeta[folder] = { kind: 'orphan', title: path.basename(abs), artist: 'folder', dir: rel, deletedAt: Date.now() };
    saveTrashMeta();
    res.json({ ok: true, ...libraryFolderTree() });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

/** Move one song's folder into an organizational folder (created when
 *  missing). The song id is path-derived, so the id changes — the response
 *  carries the new id and clients should treat it as a fresh song. */
app.post('/api/library-move', requirePin, (req, res) => {
  const s = library.song(String(req.body?.songId ?? ''));
  if (!s) return res.status(404).json({ error: 'song not found' });
  const ult = songUltPath(s.id);
  if (!ult) return res.status(404).json({ error: 'chart file not found' });
  const targetAbs = folderAbs(req.body?.target ?? '');
  if (!targetAbs) return res.status(400).json({ error: 'invalid target folder' });
  const srcDir = path.dirname(ult);
  if (path.dirname(srcDir) === targetAbs) return res.json({ ok: true, newId: s.id, unchanged: true, ...libraryFolderTree() });
  const destDir = path.join(targetAbs, path.basename(srcDir));
  if (path.resolve(destDir) === path.resolve(srcDir)) return res.json({ ok: true, newId: s.id, unchanged: true, ...libraryFolderTree() });
  if (fs.existsSync(destDir)) return res.status(409).json({ error: `"${path.basename(srcDir)}" already exists in that folder` });
  try {
    fs.mkdirSync(targetAbs, { recursive: true });
    fs.renameSync(srcDir, destDir);
    library.scan(); broadcastParty();
    const newId = path.relative(path.resolve(config.songsDir), path.join(destDir, path.basename(ult))).split(path.sep).join('/');
    io.emit('library:updated', { ids: [newId] });
    res.json({ ok: true, newId, ...libraryFolderTree() });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

app.get('/api/library/:id/video-search', async (req, res) => {
  const s = library.song(req.params.id);
  if (!s) return res.status(404).json({ error: 'not found' });
  const artist = primaryArtist(s.artist);
  const title = s.title.replace(/\s*[\[\(][^\]\)]*[\]\)]\s*/g, ' ').trim();
  const [results, secs] = await Promise.all([ytSearch(`${artist} ${title} official video`, 8), audioSeconds(s)]);
  const norm = (x: string) => mbNorm(x);
  const scored = results.map(r => {
    let score = 0;
    const t = norm(r.title);
    if (t.includes(norm(title))) score += 3;
    if (t.includes(norm(artist)) || norm(r.channel).includes(norm(artist))) score += 2;
    if (/vevo/i.test(r.channel) || norm(r.channel) === norm(artist)) score += 2;
    if (/official\s+(music\s+)?video/i.test(r.title)) score += 2;
    if (/lyric|karaoke|cover|live|remix|instrumental|reaction|8d|slowed|sped up|nightcore|tutorial/i.test(r.title)) score -= 4;
    if (secs && r.duration) {
      const diff = Math.abs(r.duration - secs);
      score += diff <= 5 ? 3 : diff <= 15 ? 1 : diff > 40 ? -3 : 0;
    }
    return { ...r, score, thumb: `https://i.ytimg.com/vi/${r.id}/mqdefault.jpg` };
  }).sort((a, b) => b.score - a.score);
  res.json({ results: scored, current: ytRef(songSpec(s), 'v'), audioSeconds: secs });
});
app.post('/api/library/:id/video', requirePin, (req, res) => {
  const s = library.song(String(req.params.id));
  const ult = songUltPath(String(req.params.id));
  const ytid = String(req.body?.ytid ?? '');
  if (!s || !ult) return res.status(404).json({ error: 'not found' });
  if (!/^[A-Za-z0-9_-]{6,}$/.test(ytid)) return res.status(400).json({ error: 'valid ytid required' });
  const spec = songSpec(s);
  const parts = spec.includes('=') ? spec.split(',').filter(p => p && !p.startsWith('v=')) : [];
  const next = [`v=${ytid}`, ...parts].join(',');
  if (!updateUltTags(ult, { VIDEO: next })) return res.status(500).json({ error: 'failed to write file' });
  videoSpecs.delete(s.id); saveVideoSpecs();
  library.scan(); broadcastParty();
  if (req.body?.download) {
    videoJobs.set(s.id, { songId: s.id, artist: s.artist, title: s.title, ytid, status: 'queued' });
    void runVideoWorker();
  }
  res.json({ ok: true, song: publicSong(library.song(s.id) ?? null) });
});
app.post('/api/library/:id/video/upload', requirePin, express.raw({ type: '*/*', limit: '400mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 4096) {
    return res.status(400).json({ error: 'Uploaded video file is empty or too small' });
  }
  const sniffed = sniffBytes(buf);
  if (sniffed.kind !== 'video' && sniffed.kind !== 'unknown') {
    return res.status(415).json({ error: `Uploaded bytes look like ${sniffed.mime}, not video` });
  }
  const origName = path.basename(String(req.query.name ?? 'video.mp4'));
  const extRaw = path.extname(origName).toLowerCase();
  if (!VIDEO_EXTS.has(extRaw)) {
    return res.status(400).json({ error: `Unsupported video type "${extRaw}" — use mp4, webm, mov, m4v or mkv` });
  }
  const baseName = fileSafe(path.basename(origName, extRaw)) || fileSafe(`${s.artist} - ${s.title}`) || 'video';
  const file = `${baseName}${extRaw}`;
  const dest = path.join(path.dirname(ultPath), file);
  try {
    fs.writeFileSync(dest, buf);
    backupOriginal(ultPath);
    if (!updateUltTags(ultPath, { VIDEO: file })) return res.status(500).json({ error: 'failed to write file' });
    videoSpecs.delete(s.id); saveVideoSpecs();
    lyricsCache.delete(s.id);
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [s.id] });
    res.json({ ok: true, file, song: publicSong(library.song(s.id) ?? null) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
// Poster frame — Studio's "use this frame as the cover" button posts a
// JPEG grabbed off the <video> element; it becomes the song's cover art.
app.post('/api/library/:id/video/poster', requirePin, express.raw({ type: '*/*', limit: '12mb' }), (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 2000 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return res.status(400).json({ error: 'expected a JPEG frame' });
  }
  const file = 'cover.jpg';
  try {
    fs.writeFileSync(path.join(path.dirname(ultPath), file), buf);
    backupOriginal(ultPath);
    if (!updateUltTags(ultPath, { COVER: file })) return res.status(500).json({ error: 'failed to write file' });
    lyricsCache.delete(s.id);
    library.scan();
    broadcastParty();
    io.emit('library:updated', { ids: [s.id] });
    res.json({ ok: true, file, song: publicSong(library.song(s.id) ?? null) });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/library/:id/video/trim', requirePin, async (req, res) => {
  const s = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  const dir = path.dirname(ultPath);
  const vidPath = s.hasVideo && s.video ? path.join(dir, s.video) : null;
  if (!vidPath || !fs.existsSync(vidPath)) {
    return res.status(400).json({ error: 'No downloaded video file to trim — download or upload one first.' });
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const startSec = Number.isFinite(Number(b.startSec)) ? Math.max(0, Number(b.startSec)) : 0;
  const endSec = Number.isFinite(Number(b.endSec)) ? Math.max(0, Number(b.endSec)) : null;
  if (endSec != null && endSec <= startSec + 0.5) {
    return res.status(400).json({ error: 'End must be at least 0.5s after start.' });
  }
  const safeBase = fileSafe(path.basename(vidPath, path.extname(vidPath))) || 'video';
  const file = `${safeBase}-trim.mp4`;
  const dest = path.join(dir, file);
  // Re-encode (not -c copy) — keyframe-snapped cuts drift seconds off, and the
  // trimmed video needs frame-accurate lyric sync.
  const args = ['-y', '-v', 'error', '-ss', startSec.toFixed(3), '-i', vidPath];
  if (endSec != null) args.push('-to', (endSec - startSec).toFixed(3));
  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '21', '-c:a', 'aac', '-b:a', '160k', dest);
  const ok = await new Promise<boolean>(resolve => {
    const child = spawn('ffmpeg', args);
    child.on('close', code => resolve(code === 0 && fs.existsSync(dest)));
    child.on('error', () => resolve(false));
    setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 180_000).unref();
  });
  if (!ok) return res.status(500).json({ error: 'ffmpeg could not trim the video.' });
  backupOriginal(ultPath);
  if (!updateUltTags(ultPath, { VIDEO: file })) return res.status(500).json({ error: 'failed to write file' });
  lyricsCache.delete(s.id);
  library.scan();
  broadcastParty();
  io.emit('library:updated', { ids: [s.id] });
  res.json({ ok: true, file, song: publicSong(library.song(s.id) ?? null) });
});
app.post('/api/library-videos/enabled', requirePin, (req, res) => {
  const enabled = !!req.body?.enabled;
  let n = 0;
  for (const s of library.songs) {
    const ult = songUltPath(s.id);
    if (!ult) continue;
    if (!enabled && s.videoRef) {
      videoSpecs.set(s.id, s.videoRef);
      if (updateUltTags(ult, { VIDEO: '' })) n++;
    } else if (enabled && !s.videoRef && videoSpecs.has(s.id)) {
      if (updateUltTags(ult, { VIDEO: videoSpecs.get(s.id)! })) { videoSpecs.delete(s.id); n++; }
    }
  }
  saveVideoSpecs();
  library.scan(); broadcastParty();
  res.json({ ok: true, changed: n });
});
app.put('/api/library/:id/variants', (req, res) => {
  const a = library.song(req.params.id);
  const other = typeof req.body?.songId === 'string' ? library.song(req.body.songId) : undefined;
  if (!a || !other) return res.status(404).json({ error: 'song not found' });
  if (a.id === other.id) return res.status(400).json({ error: 'cannot link a song to itself' });
  library.linkVariantsManual(a.id, other.id);
  saveUqSettings({ variantLinks: library.manualLinkPairs() });
  res.json({ ok: true, variantIds: library.song(a.id)!.variantIds ?? [] });
});
app.delete('/api/library/:id/variants', (req, res) => {
  const a = library.song(req.params.id);
  const other = typeof req.body?.songId === 'string' ? library.song(req.body.songId) : undefined;
  if (!a || !other) return res.status(404).json({ error: 'song not found' });
  library.unlinkVariantsManual(a.id, other.id);
  saveUqSettings({ variantLinks: library.manualLinkPairs() });
  res.json({ ok: true, variantIds: library.song(a.id)!.variantIds ?? [] });
});
app.delete('/api/library/:id', requirePin, (req, res) => {
  const song = library.song(String(req.params.id));
  if (!song) return res.status(404).json({ error: 'not found' });
  const songDir = path.resolve(config.songsDir, path.dirname(song.id));
  const root = path.resolve(config.songsDir);
  if (!songDir.startsWith(root + path.sep) && songDir !== root) {
    return res.status(400).json({ error: 'invalid song path' });
  }
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  const base = path.basename(songDir);
  let target = path.join(TRASH_DIR, base);
  if (fs.existsSync(target)) target = path.join(TRASH_DIR, `${base}-${Date.now()}`);
  try {
    state.trashMeta[path.basename(target)] = { title: song.title, artist: song.artist, deletedAt: Date.now() };
    try {
      fs.renameSync(songDir, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        fs.cpSync(songDir, target, { recursive: true });
        fs.rmSync(songDir, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
    saveTrashMeta();
  } catch (e) {
    delete state.trashMeta[path.basename(target)];
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  const removedIds = library.removeByFolder(path.dirname(song.id));
  if (removedIds.length === 0) library.scan();
  broadcastParty();
  io.emit('library:updated', { removed: removedIds.length ? removedIds : [song.id] });
  res.json({ ok: true, trashed: path.basename(target), removed: removedIds });
});
app.get('/api/trash', (_req, res) => {
  const items = trashFolders().map(f => {
    const m = state.trashMeta[f];
    const deletedAt = m?.deletedAt ?? (() => { try { return fs.statSync(path.join(TRASH_DIR, f)).birthtimeMs; } catch { return 0; } })();
    return {
      folder: f, kind: m?.kind ?? 'song', title: m?.title ?? f, artist: m?.artist ?? '',
      deletedAt, daysLeft: Math.max(0, Math.ceil((TRASH_KEEP_MS - (Date.now() - deletedAt)) / 86400000)),
    };
  }).sort((a, b) => b.deletedAt - a.deletedAt);
  res.json({ items });
});
app.post('/api/trash/restore', requirePin, (req, res) => {
  const folder = String(req.body?.folder ?? '');
  if (!folder || folder.includes('..') || folder.includes('/') || folder.includes('\\')) {
    return res.status(400).json({ error: 'invalid folder' });
  }
  const src = path.join(TRASH_DIR, folder);
  if (!fs.existsSync(src)) return res.status(404).json({ error: 'not in trash' });
  const m = state.trashMeta[folder];
  const kind = m?.kind ?? 'song';
  let dest: string;
  let inner: string | null = null;
  const root = path.resolve(config.songsDir);
  if (kind === 'file' && m?.dir && m?.name) {
    const songDir = path.resolve(root, m.dir);
    if (!songDir.startsWith(root + path.sep) || !fs.existsSync(songDir)) {
      return res.status(409).json({ error: 'song folder no longer exists' });
    }
    inner = path.join(src, m.name);
    dest = path.join(songDir, m.name);
    if (!fs.existsSync(inner)) return res.status(404).json({ error: 'file missing from trash entry' });
  } else if (kind === 'project' && m?.rel) {
    inner = path.join(src, path.basename(m.rel));
    dest = path.join(STUDIO_PROJECTS_DIR, m.rel);
    if (!fs.existsSync(inner)) return res.status(404).json({ error: 'file missing from trash entry' });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
  } else {
    dest = path.join(root, kind === 'orphan' && m?.dir ? m.dir : folder.replace(/-\d{13}$/, ''));
  }
  if (!path.resolve(dest).startsWith(root + path.sep) && kind !== 'project') {
    return res.status(400).json({ error: 'invalid restore target' });
  }
  if (kind === 'project' && !path.resolve(dest).startsWith(path.resolve(STUDIO_PROJECTS_DIR) + path.sep)) {
    return res.status(400).json({ error: 'invalid restore target' });
  }
  if (fs.existsSync(dest)) return res.status(409).json({ error: 'a file or folder with that name already exists' });
  try { fs.renameSync(inner ?? src, dest); fs.rmSync(src, { recursive: true, force: true }); } catch (e) {
    return res.status(500).json({ error: `restore failed: ${(e as Error).message}` });
  }
  delete state.trashMeta[folder];
  saveTrashMeta();
  library.scan();
  res.json({ ok: true });
});
app.delete('/api/trash/:folder', requirePin, (req, res) => {
  const folder = String(req.params.folder);
  if (folder.includes('..') || folder.includes('/') || folder.includes('\\')) {
    return res.status(400).json({ error: 'invalid folder' });
  }
  fs.rmSync(path.join(TRASH_DIR, folder), { recursive: true, force: true });
  delete state.trashMeta[folder];
  saveTrashMeta();
  res.json({ ok: true });
});
app.get('/api/library/:id/quality', (req, res) => {
  const s = library.song(String(req.params.id));
  if (!s) return res.status(404).json({ error: 'not found' });
  const ids = [s.id, ...(s.variantIds ?? [])];
  const charts = ids.map(id => {
    const t = library.song(id);
    const ultPath = t ? songUltPath(id) : null;
    if (!t || !ultPath || !fs.existsSync(ultPath)) return null;
    try {
      const q = chartQuality(decodeUlt(fs.readFileSync(ultPath)), t.lengthMs ?? t.estLengthMs ?? null, !!t.explicit);
      return { id, title: t.title, artist: t.artist, ...q };
    } catch { return null; }
  }).filter(Boolean);
  res.json({ charts });
});
app.get('/api/library/:id/loudness', async (req, res) => {
  const s = library.song(String(req.params.id));
  if (!s) return res.status(404).json({ error: 'not found' });
  const ultPath = songUltPath(s.id);
  const audioPath = ultPath && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
  if (audioPath && fs.existsSync(audioPath)) {
    const hit = cachedLoudness(s.id, audioPath);
    if (hit) return res.json({ ...hit, songId: s.id });
  }
  if (!audioPath || !fs.existsSync(audioPath)) return res.json({ songId: s.id, lufs: null, peakDb: null });
  const l = await measureLoudness(audioPath);
  if (!l) return res.json({ songId: s.id, lufs: null, peakDb: null });
  storeLoudness(s.id, l, audioPath);
  res.json({ ...l, songId: s.id });
});
app.post('/api/library/:id/fix-cover', async (req, res) => {
  if (!integrations.autoCover) {
    return res.status(403).json({ error: 'automatic cover art is disabled (Settings → Integrations)' });
  }
  const song = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const songDir = path.dirname(ultPath);
  const query = `${song.artist} ${song.title}`.trim();
  if (!query) return res.status(400).json({ error: 'no artist/title to search' });

  const fetchBuf = async (url: string) => {
    const r = await fetch(url, { headers: { 'user-agent': 'UltraQueue/0.1' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };

  let img: Buffer | null = null;
  let source = '';
  try {
    const dz = await fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=5`)
      .then(r => r.json()) as { data?: { album?: { cover_xl?: string; cover_big?: string } }[] };
    const cover = dz.data?.find(d => d.album?.cover_xl)?.album?.cover_xl
      ?? dz.data?.find(d => d.album?.cover_big)?.album?.cover_big;
    if (cover) { img = await fetchBuf(cover); source = 'deezer'; }
  } catch { /* fall through to iTunes */ }
  if (!img) {
    try {
      const it = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=3`)
        .then(r => r.json()) as { results?: { artworkUrl100?: string }[] };
      const art = it.results?.find(r => r.artworkUrl100)?.artworkUrl100
        ?.replace('100x100bb', '600x600bb');
      if (art) { img = await fetchBuf(art); source = 'itunes'; }
    } catch { /* no art found */ }
  }
  if (!img) return res.status(404).json({ error: 'no cover art found online' });
  if (img.length < 2000) return res.status(502).json({ error: 'cover art response too small' });

  fs.writeFileSync(path.join(songDir, 'cover.jpg'), img);
  if (!updateUltTags(ultPath, { COVER: 'cover.jpg' })) {
    return res.status(500).json({ error: 'failed to update chart tags' });
  }
  library.scan();
  broadcastParty();
  res.json({ ok: true, source });
});
app.get('/api/library-albums/fill', (req, res) => {
  res.json({ ...albumFill, results: req.query.results ? albumFill.results : undefined });
});
app.post('/api/library-albums/fill', (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const dryRun = !!req.body?.dryRun;
  if (!dryRun && !pinOk(req)) {
    return res.status(403).json({ error: 'host-pin', message: 'Host PIN required — enter it in Settings → Host controls.' });
  }
  if (!albumFill.running) void runAlbumFill(dryRun, Number(req.body?.limit) || 0);
  res.json({ ...albumFill, running: true, results: undefined });
});
app.post('/api/library/:id/musicbrainz', async (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const song = library.song(req.params.id);
  const ultPath = songUltPath(req.params.id);
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const url = String(req.body?.url ?? '').trim();
  const m = /musicbrainz\.org\/(release|release-group)\/([0-9a-f-]{36})/i.exec(url)
    ?? /^\s*(release|release-group)[\/:]([0-9a-f-]{36})\s*$/i.exec(url)
    ?? /^\s*()([0-9a-f-]{36})\s*$/i.exec(url);
  if (!m) return res.status(400).json({ error: 'not a MusicBrainz link — paste a musicbrainz.org/release/… URL' });
  const isGroup = m[1] === 'release-group';
  const mbid = m[2];

  const MB = 'https://musicbrainz.org/ws/2';
  const ua = { 'user-agent': 'UltraQueue/0.1 (karaoke companion)' };
  const j = async (u: string) => {
    const r = await fetch(u, { headers: ua });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(u).hostname}`);
    return r.json();
  };
  try {
    let releaseId = mbid;
    if (isGroup) {
      const g = await j(`${MB}/release-group/${mbid}?fmt=json&inc=releases`) as { releases?: { id: string }[] };
      releaseId = g.releases?.[0]?.id ?? '';
      if (!releaseId) throw new Error('release group has no releases');
    }
    type MbCredit = { name?: string; artist?: { name?: string }; joinphrase?: string };
    type MbTrack = { title?: string; 'artist-credit'?: MbCredit[] };
    const rel = await j(`${MB}/release/${releaseId}?fmt=json&inc=artists+recordings`) as {
      title?: string; date?: string; 'artist-credit'?: MbCredit[];
      media?: { tracks?: MbTrack[] }[];
    };
    const tracks = (rel.media ?? []).flatMap(md => md.tracks ?? []);
    const want = song.title.trim().toLowerCase();
    const track = tracks.find(t => (t.title ?? '').trim().toLowerCase() === want)
      ?? tracks.find(t => { const x = (t.title ?? '').trim().toLowerCase(); return x && (x.includes(want) || want.includes(x)); })
      ?? tracks[0];
    const credit = (cs?: MbCredit[]) =>
      (cs ?? []).map(c => (c.name ?? c.artist?.name ?? '') + (c.joinphrase ?? '')).join('').trim() || undefined;
    const artist = credit(track?.['artist-credit']) ?? credit(rel['artist-credit']);
    const title = track?.title?.trim();
    const album = rel.title?.trim();
    const year = rel.date?.slice(0, 4) ?? '';

    let cover = false;
    try {
      const ca = await j(`https://coverartarchive.org/release/${releaseId}`) as
        { images?: { front?: boolean; image?: string }[] };
      const img = ca.images?.find(i => i.front)?.image ?? ca.images?.[0]?.image;
      if (img) {
        const r = await fetch(img, { headers: ua });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 2000) {
            fs.writeFileSync(path.join(path.dirname(ultPath), 'cover.jpg'), buf);
            cover = true;
          }
        }
      }
    } catch { /* cover art optional */ }

    const updates: Record<string, string> = { MUSICBRAINZ: url };
    if (artist) updates.ARTIST = artist;
    if (title) updates.TITLE = title;
    if (album) updates.ALBUM = album;
    if (year) updates.YEAR = year;
    if (cover) updates.COVER = 'cover.jpg';
    if (!updateUltTags(ultPath, updates)) {
      return res.status(500).json({ error: 'failed to update chart tags' });
    }
    library.scan();
    broadcastParty();
    res.json({ ok: true, applied: { artist, title, album, year }, cover });
  } catch (e) {
    res.status(502).json({ error: `MusicBrainz lookup failed: ${(e as Error).message}` });
  }
});
app.get('/api/artist-info', async (req, res) => {
  if (!integrations.musicbrainz) {
    return res.status(403).json({ error: 'MusicBrainz integration is disabled (Settings → Integrations)' });
  }
  const name = primaryArtist(String(req.query.name ?? '').trim().slice(0, 100));
  if (!name) return res.status(400).json({ error: 'name required' });
  const key = name.toLowerCase();
  if (artistInfoCache.has(key)) {
    const c = artistInfoCache.get(key);
    return c ? res.json(c) : res.status(404).json({ error: 'no match' });
  }
  const remember = (v: ArtistInfo | null) => {
    artistInfoCache.set(key, v);
    if (artistInfoCache.size > 300) artistInfoCache.delete(artistInfoCache.keys().next().value!);
  };
  try {
    const found = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(`artist:"${name}"`)}&fmt=json&limit=5`) as {
      artists?: { id: string; name: string; score?: number }[];
    };
    const artists = found.artists ?? [];
    const pick = artists.find(a => a.name.toLowerCase() === key) ?? artists[0];
    if (!pick) { remember(null); return res.status(404).json({ error: 'no artist match' }); }

    const full = await mbFetch(`${MB}/artist/${pick.id}?fmt=json&inc=url-rels`) as {
      relations?: { type?: string; url?: { resource?: string } }[];
    };
    const rels = full.relations ?? [];
    const wikiRel = rels.find(r => r.type === 'wikipedia')?.url?.resource ?? '';
    const wdRel = rels.find(r => r.type === 'wikidata')?.url?.resource ?? '';

    let page = '';
    if (/wikipedia\.org\/wiki\//.test(wikiRel)) {
      page = decodeURIComponent(wikiRel.split('/wiki/')[1]);
    } else if (/wikidata\.org\/wiki\/(Q\d+)/.test(wdRel)) {
      // resolve the wikidata entity to its enwiki title
      const qid = wdRel.match(/wikidata\.org\/wiki\/(Q\d+)/)![1];
      try {
        const wd = await fetch(
          `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks&sitefilter=enwiki&format=json`);
        if (wd.ok) {
          const d = await wd.json();
          page = d?.entities?.[qid]?.sitelinks?.enwiki?.title ?? '';
        }
      } catch { /* optional */ }
    }

    let out: ArtistInfo | null = null;
    if (page) {
      try {
        const wr = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`);
        if (wr.ok) {
          const s = await wr.json() as { title?: string; extract?: string; thumbnail?: { source: string } };
          if (s.extract) {
            out = { title: s.title ?? pick.name, extract: s.extract, thumbnail: s.thumbnail?.source, artist: pick.name };
          }
        }
      } catch { /* fall through */ }
    }
    remember(out);
    if (!out) return res.status(404).json({ error: 'no wikipedia page linked' });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: `artist lookup failed: ${(e as Error).message}` });
  }
});
app.post('/api/library/:id/normalize-artist', requirePin, (req, res) => {
  const song = library.song(String(req.params.id));
  const ultPath = songUltPath(String(req.params.id));
  if (!song || !ultPath) return res.status(404).json({ error: 'not found' });
  const m = FEAT_RE.exec(song.artist.trim());
  if (!m) return res.status(400).json({ error: 'artist has no featuring part' });
  const updates: Record<string, string> = { ARTIST: m[1].trim() };
  if (!/feat\.?|featuring|ft\./i.test(song.title)) {
    updates.TITLE = `${song.title} (feat. ${m[2].trim()})`;
  }
  if (!updateUltTags(ultPath, updates)) return res.status(500).json({ error: 'failed to update tags' });
  library.scan();
  broadcastParty();
  res.json({ ok: true });
});
// ---------- Artist profile overrides (photo & alias merge) ----------
interface ArtistOverride {
  canonical?: string;
  photoUrl?: string;
  photoVersion?: number;
  aliases?: string[];
}
const artistOverridesFile = path.join(UQ_DATA_DIR, '.ultraqueue-artists.json');
const artistArtDir = path.join(UQ_DATA_DIR, '.ultraqueue-artist-art');
const artistArtFile = (key: string) => path.join(artistArtDir, createHash('sha256').update(key).digest('hex') + '.jpg');
const loadArtistOverrides = (): Record<string, ArtistOverride> => {
  try {
    const raw = JSON.parse(fs.readFileSync(artistOverridesFile, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
};
const saveArtistOverrides = (data: Record<string, ArtistOverride>) => {
  fs.mkdirSync(UQ_DATA_DIR, { recursive: true });
  const tmp = `${artistOverridesFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, artistOverridesFile);
};
const resolveArtistOverride = (rawName: string): { key: string; override: ArtistOverride | null } => {
  const map = loadArtistOverrides();
  const target = primaryArtist(rawName).trim().toLowerCase();
  if (map[target]) return { key: target, override: map[target] };
  for (const [k, ov] of Object.entries(map)) {
    if (ov.aliases?.some(a => a.trim().toLowerCase() === target)) return { key: k, override: ov };
  }
  return { key: target, override: null };
};
const artistCustomPhotoUrl = (key: string, ov: ArtistOverride | null): string | null => {
  if (!ov) return null;
  if (ov.photoVersion && fs.existsSync(artistArtFile(key))) {
    return `/api/artists/${encodeURIComponent(key)}/photo?v=${ov.photoVersion}`;
  }
  if (ov.photoUrl && /^https?:\/\//i.test(ov.photoUrl)) return ov.photoUrl;
  return null;
};
const chartQualityMemo = new Map<string, { mtimeMs: number; score: number }>();
function quickChartQuality(songId: string, lengthMs: number | null, explicit: boolean): number | null {
  try {
    const ultPath = songUltPath(songId);
    if (!ultPath) return null;
    const mtimeMs = fs.statSync(ultPath).mtimeMs;
    const cached = chartQualityMemo.get(songId);
    if (cached && cached.mtimeMs === mtimeMs) return cached.score;
    const score = chartQuality(decodeUlt(fs.readFileSync(ultPath)), lengthMs, explicit).score;
    chartQualityMemo.set(songId, { mtimeMs, score });
    if (chartQualityMemo.size > 2000) chartQualityMemo.delete(chartQualityMemo.keys().next().value!);
    return score;
  } catch { return null; }
}

app.get('/api/artists/:name/photo', (req, res) => {
  const raw = decodeURIComponent(String(req.params.name));
  const { key } = resolveArtistOverride(raw);
  const file = artistArtFile(key);
  if (!fs.existsSync(file)) return res.sendStatus(404);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(file, { dotfiles: 'allow' });
});

app.put('/api/artists/:name', requirePin, async (req, res) => {
  const raw = primaryArtist(decodeURIComponent(String(req.params.name))).trim();
  if (!raw) return res.status(400).json({ error: 'Artist name required' });
  const { key } = resolveArtistOverride(raw);
  const all = loadArtistOverrides();
  const ov: ArtistOverride = { ...(all[key] ?? {}), canonical: all[key]?.canonical || raw };
  const body = (req.body ?? {}) as { photoUrl?: string | null; aliases?: string[]; refreshImage?: boolean };

  if (body.photoUrl === null || body.photoUrl === '') {
    delete ov.photoUrl;
    delete ov.photoVersion;
    fs.rmSync(artistArtFile(key), { force: true });
  } else if (typeof body.photoUrl === 'string') {
    const trimmed = body.photoUrl.trim();
    if (/^data:image\/(?:jpeg|png|webp);base64,/.test(trimmed)) {
      if (trimmed.length > 12_000_000) return res.status(400).json({ error: 'Invalid image size' });
      const data = /^data:image\/(?:jpeg|png|webp);base64,(.+)$/.exec(trimmed)!;
      try {
        const input = sharp(Buffer.from(data[1], 'base64'), { limitInputPixels: 40_000_000 });
        if (!['jpeg', 'png', 'webp'].includes((await input.metadata()).format)) throw new Error();
        const jpg = await input.rotate().resize(640, 640, { fit: 'cover' }).jpeg({ quality: 88 }).toBuffer();
        fs.mkdirSync(artistArtDir, { recursive: true });
        const target = artistArtFile(key);
        fs.writeFileSync(`${target}.tmp`, jpg);
        fs.renameSync(`${target}.tmp`, target);
        ov.photoVersion = Date.now();
        delete ov.photoUrl;
      } catch { return res.status(400).json({ error: 'Cannot read this image' }); }
    } else if (/^https?:\/\/\S+$/i.test(trimmed)) {
      ov.photoUrl = trimmed.slice(0, 1000);
      delete ov.photoVersion;
      fs.rmSync(artistArtFile(key), { force: true });
    } else {
      return res.status(400).json({ error: 'Enter an http(s) URL or upload an image' });
    }
  }

  if (Array.isArray(body.aliases)) {
    const seen = new Set<string>([key]);
    const cleanAliases: string[] = [];
    for (const a of body.aliases) {
      if (typeof a !== 'string') continue;
      const t = a.trim().slice(0, 100);
      const lk = t.toLowerCase();
      if (!t || seen.has(lk)) continue;
      seen.add(lk);
      cleanAliases.push(t);
    }
    if (cleanAliases.length) ov.aliases = cleanAliases;
    else delete ov.aliases;
  }

  if (!ov.photoUrl && !ov.photoVersion && !ov.aliases?.length) delete all[key];
  else all[key] = ov;
  saveArtistOverrides(all);

  let image = artistCustomPhotoUrl(key, all[key] ?? null);
  if (body.refreshImage) {
    artistImageCache.delete(key);
    for (const a of ov.aliases ?? []) artistImageCache.delete(a.toLowerCase());
    if (!image) image = await lookupArtistImage(ov.canonical || raw);
  }
  res.json({ ok: true, key, aliases: ov.aliases ?? [], customPhoto: artistCustomPhotoUrl(key, all[key] ?? null), image });
});

app.get('/api/artists/:name', (req, res) => {
  const decoded = primaryArtist(decodeURIComponent(req.params.name)).trim();
  const { key, override } = resolveArtistOverride(decoded);
  const aliases = override?.aliases ?? [];
  const nameSet = new Set<string>([key, decoded.toLowerCase(), ...aliases.map(a => a.trim().toLowerCase())]);
  const songs = library.songs.filter(s => nameSet.has(primaryArtist(s.artist).toLowerCase()));
  const songIds = new Set(songs.map(s => s.id));
  const songTitleKeys = new Set(songs.map(s => `${primaryArtist(s.artist).toLowerCase()}::${cleanName(s.title).toLowerCase()}`));

  const votes = party.state.votes;
  const voteCount = (id: string) => votes[id]?.length ?? 0;

  // Match history rows by artist/alias set OR owned song id
  const sung = combinedHistory().filter(e =>
    (e.songId && songIds.has(e.songId)) ||
    nameSet.has(primaryArtist(e.artist).toLowerCase()) ||
    songTitleKeys.has(`${primaryArtist(e.artist).toLowerCase()}::${cleanName(e.title ?? '').toLowerCase()}`));

  // Aggregate per-song plays & best score
  const perSongPlays = new Map<string, number>();
  const perSongBest = new Map<string, number>();
  const bumpSong = (songKey: string, score: number) => {
    perSongPlays.set(songKey, (perSongPlays.get(songKey) ?? 0) + 1);
    if (score > (perSongBest.get(songKey) ?? 0)) perSongBest.set(songKey, score);
  };
  let best = 0;
  let totalScore = 0;
  const singerMap = new Map<string, { name: string; count: number }>();
  const bumpSinger = (rawSinger?: string) => {
    const trimmed = rawSinger?.trim();
    if (!trimmed) return;
    const canonicalName = (players.canonical(trimmed)?.name ?? trimmed).trim();
    const sKey = canonicalName.toLowerCase();
    const prev = singerMap.get(sKey);
    if (prev) prev.count += 1;
    else singerMap.set(sKey, { name: canonicalName, count: 1 });
  };
  for (const e of sung) {
    const s1 = typeof e.score === 'number' ? e.score : 0;
    const s2 = typeof e.score2 === 'number' ? e.score2 : 0;
    const top = Math.max(s1, s2);
    if (top > best) best = top;
    totalScore += s1 + s2;
    bumpSinger(e.singer);
    if (e.partner) bumpSinger(e.partner);
    const k = e.songId || `${primaryArtist(e.artist).toLowerCase()}::${cleanName(e.title ?? '').toLowerCase()}`;
    bumpSong(k, top);
  }
  const singerCounts = [...singerMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const enriched = songs.map(s => {
    const pub = publicSong(s)!;
    const fallbackKey = `${primaryArtist(s.artist).toLowerCase()}::${cleanName(s.title).toLowerCase()}`;
    const timesSung = (perSongPlays.get(s.id) ?? 0) + (perSongPlays.get(fallbackKey) ?? 0);
    const bestScore = Math.max(perSongBest.get(s.id) ?? 0, perSongBest.get(fallbackKey) ?? 0, pub.best?.score ?? 0);
    return {
      ...pub,
      votes: voteCount(s.id),
      timesSung,
      bestScore,
      chartQuality: quickChartQuality(s.id, pub.lengthMs ?? null, !!pub.explicit),
    };
  }).sort((a, b) =>
    (b.timesSung - a.timesSung) ||
    (b.bestScore - a.bestScore) ||
    (b.votes - a.votes) ||
    cleanName(a.title ?? '').localeCompare(cleanName(b.title ?? '')));

  const topTracks = enriched
    .filter(s => s.timesSung > 0 || s.bestScore > 0 || s.votes > 0)
    .slice(0, 5);
  const genres = [...new Set(songs.map(s => s.genre).filter(Boolean))].slice(0, 6);

  // Locate matching Essentials collection if generated or manually created
  const allCols = evalCollections(false);
  const essentials = allCols.find(c =>
    (c.id.startsWith('auto:artist:') && nameSet.has(c.id.slice('auto:artist:'.length).trim().toLowerCase())) ||
    nameSet.has(c.name.replace(/\s+(essentials|hits|classics|best of|collection)$/i, '').trim().toLowerCase())
  ) ?? null;

  const displayName = override?.canonical || (songs[0] ? primaryArtist(songs[0].artist) : decoded);
  res.json({
    artist: displayName,
    count: songs.length,
    songs: enriched,
    topTracks,
    sung: sung.length,
    totalScore,
    best,
    singers: singerCounts.slice(0, 8).map(s => s.name),
    singerCounts,
    genres,
    aliases,
    customPhoto: artistCustomPhotoUrl(key, override),
    essentialsCollection: essentials ? { id: essentials.id, name: essentials.name, count: essentials.songIds.length } : null,
  });
});
/** Artist photo lookup — Deezer, TheAudioDB, direct Wikipedia, MusicBrainz→Wikipedia; caches hits. */
const ARTIST_UA = 'UltraQueue/1.0 (https://github.com/iambenjaminwild/uq)';
async function lookupArtistImage(name: string): Promise<string | null> {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (artistImageCache.has(key)) {
    const cached = artistImageCache.get(key);
    if (cached) return cached;
  }
  const remember = (v: string | null) => {
    if (v) {
      artistImageCache.set(key, v);
      if (artistImageCache.size > 500) artistImageCache.delete(artistImageCache.keys().next().value!);
    }
    return v;
  };
  const hdrs = { 'User-Agent': ARTIST_UA, Accept: 'application/json' };
  // 1) wiki thumbnail already resolved by the artist-info path
  const info = artistInfoCache.get(key);
  if (info?.thumbnail) return remember(info.thumbnail);
  // 2) Deezer artist search — free, no key, square artist photos
  try {
    const dr = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`, {
      headers: hdrs, signal: AbortSignal.timeout(8_000),
    });
    if (dr.ok) {
      const d = await dr.json() as { data?: { name?: string; picture_xl?: string; picture_big?: string; picture_medium?: string }[] };
      const exact = (d.data ?? []).find(a => (a.name ?? '').trim().toLowerCase() === key);
      const hit = exact ?? (d.data ?? []).find(a => (a.name ?? '').toLowerCase().includes(key)) ?? d.data?.[0];
      const img = hit?.picture_xl ?? hit?.picture_big ?? hit?.picture_medium;
      if (img && !/\/artist\/\/\d+x\d+/.test(img)) return remember(img);
    }
  } catch { /* fall through */ }
  // 3) TheAudioDB public free search (handles pop groups like BTS & S Club 7 reliably)
  try {
    const ar = await fetch(`https://www.theaudiodb.com/api/v1/json/2/search.php?s=${encodeURIComponent(name)}`, {
      headers: hdrs, signal: AbortSignal.timeout(8_000),
    });
    if (ar.ok) {
      const ad = await ar.json() as { artists?: { strArtist?: string; strArtistThumb?: string; strArtistFanart?: string }[] | null };
      const list = ad.artists ?? [];
      const pick = list.find(a => (a.strArtist ?? '').trim().toLowerCase() === key) ?? list[0];
      const img = pick?.strArtistThumb || pick?.strArtistFanart;
      if (img) return remember(img);
    }
  } catch { /* fall through */ }
  // 4) Direct Wikipedia REST summary lookup (works even when MusicBrainz integration is off)
  for (const title of [name, `${name} (band)`, `${name} (group)`]) {
    try {
      const wr = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/\s+/g, '_'))}`, {
        headers: hdrs, signal: AbortSignal.timeout(8_000),
      });
      if (wr.ok) {
        const s = await wr.json() as { type?: string; thumbnail?: { source: string }; originalimage?: { source: string } };
        if (s.type !== 'disambiguation') {
          const img = s.thumbnail?.source ?? s.originalimage?.source;
          if (img) return remember(img);
        }
      }
    } catch { /* fall through */ }
  }
  // 5) MusicBrainz → Wikipedia thumbnail (when integration is on)
  if (integrations.musicbrainz) {
    try {
      const found = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(`artist:"${name}"`)}&fmt=json&limit=3`) as {
        artists?: { id: string; name: string }[];
      };
      const pick = (found.artists ?? []).find(a => a.name.toLowerCase() === key) ?? found.artists?.[0];
      if (pick) {
        const full = await mbFetch(`${MB}/artist/${pick.id}?fmt=json&inc=url-rels`) as {
          relations?: { type?: string; url?: { resource?: string } }[];
        };
        const wikiRel = (full.relations ?? []).find(r => r.type === 'wikipedia')?.url?.resource ?? '';
        if (/wikipedia\.org\/wiki\//.test(wikiRel)) {
          const page = decodeURIComponent(wikiRel.split('/wiki/')[1]);
          const wr = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`, {
            headers: hdrs, signal: AbortSignal.timeout(8_000),
          });
          if (wr.ok) {
            const s = await wr.json() as { thumbnail?: { source: string } };
            if (s.thumbnail?.source) return remember(s.thumbnail.source);
          }
        }
      }
    } catch { /* fall through */ }
  }
  return null;
}

const artistLogoCache = new Map<string, string>();
/** Transparent PNG artist logo lookup via TheAudioDB public API; caches hits only. */
async function lookupArtistLogo(name: string): Promise<string | null> {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const cached = artistLogoCache.get(key);
  if (cached) return cached;
  try {
    const ar = await fetch(`https://www.theaudiodb.com/api/v1/json/2/search.php?s=${encodeURIComponent(name)}`, {
      headers: { 'User-Agent': ARTIST_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (ar.ok) {
      const ad = await ar.json() as { artists?: { strArtist?: string; strArtistLogo?: string; strArtistClearart?: string }[] | null };
      const list = ad.artists ?? [];
      const pick = list.find(a => (a.strArtist ?? '').trim().toLowerCase() === key) ?? list[0];
      const logo = pick?.strArtistLogo || null;
      if (logo) {
        artistLogoCache.set(key, logo);
        if (artistLogoCache.size > 500) artistLogoCache.delete(artistLogoCache.keys().next().value!);
        return logo;
      }
    }
  } catch { /* fall through to text title */ }
  return null;
}

app.get('/api/artist-image', async (req, res) => {
  const name = primaryArtist(String(req.query.name ?? '').trim().slice(0, 100));
  if (!name) return res.status(400).json({ error: 'name required' });
  const refresh = req.query.refresh === '1';
  const { key, override } = resolveArtistOverride(name);
  const custom = artistCustomPhotoUrl(key, override);
  if (custom) return res.json({ image: custom, source: 'custom' });
  if (refresh) {
    artistImageCache.delete(key);
    for (const a of override?.aliases ?? []) artistImageCache.delete(a.toLowerCase());
  }
  try {
    const image = await lookupArtistImage(override?.canonical || name);
    return image ? res.json({ image, source: 'remote' }) : res.status(404).json({ error: 'no image' });
  } catch (e) {
    res.status(502).json({ error: `image lookup failed: ${(e as Error).message}` });
  }
});
const coverDir = path.join(UQ_DATA_DIR, '.ultraqueue-collection-art');
const coverFile = (id: string) => path.join(coverDir, createHash('sha256').update(id).digest('hex') + '.jpg');

function inspectCollectionArt() {
  const all = evalCollections(true);
  const byId = new Map(all.map(c => [c.id, c]));
  const missing: { id: string; name: string; coverVersion: number; exists: boolean }[] = [];
  let tracked = 0;
  for (const [id, ov] of Object.entries(collectionsRepo.data.overrides ?? {})) {
    if (!ov?.coverVersion) continue;
    tracked++;
    if (!fs.existsSync(coverFile(id))) {
      const col = byId.get(id);
      missing.push({ id, name: col?.name ?? id, coverVersion: ov.coverVersion, exists: Boolean(col) });
    }
  }
  let files = 0;
  try { files = fs.readdirSync(coverDir).filter(f => f.endsWith('.jpg')).length; } catch { /* none */ }
  return { tracked, files, missing };
}

async function healCollectionCover(id: string): Promise<string | null> {
  const col = evalCollections(true).find(c => c.id === id);
  const ov = collectionsRepo.data.overrides[id];
  if (!col) {
    if (ov?.coverVersion) {
      delete ov.coverVersion;
      collectionsRepo.save();
      pushCollections();
    }
    return null;
  }
  try {
    const jpg = await renderCover({ name: col.name, spec: fallbackSpec(col.name) });
    fs.mkdirSync(coverDir, { recursive: true });
    const target = coverFile(id);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, jpg);
    fs.renameSync(tmp, target);
    return target;
  } catch {
    if (ov?.coverVersion) {
      delete ov.coverVersion;
      collectionsRepo.save();
      pushCollections();
    }
    return null;
  }
}

app.get('/api/collections/art/health', (_req, res) => {
  res.json(inspectCollectionArt());
});

app.post('/api/collections/art/repair', requirePin, async (_req, res) => {
  const { missing } = inspectCollectionArt();
  let repaired = 0;
  let pruned = 0;
  let failed = 0;
  for (const m of missing) {
    if (!m.exists) {
      const ov = collectionsRepo.data.overrides[m.id];
      if (ov?.coverVersion) { delete ov.coverVersion; pruned++; }
      continue;
    }
    const target = await healCollectionCover(m.id);
    if (target) repaired++;
    else failed++;
  }
  if (pruned > 0) collectionsRepo.save();
  if (repaired > 0 || pruned > 0) pushCollections();
  res.json({ ok: true, repaired, pruned, failed, ...inspectCollectionArt() });
});

app.get('/api/collections/:id/cover', async (req, res) => {
  const id = String(req.params.id);
  const ov = collectionsRepo.data.overrides[id];
  if (!ov?.coverVersion) return res.sendStatus(404);
  const file = coverFile(id);
  if (!fs.existsSync(file)) {
    const healed = await healCollectionCover(id);
    if (!healed) return res.sendStatus(404);
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(file, { dotfiles: 'allow' });
});
app.put('/api/collections/:id/cover', requirePin, async (req, res) => {
  const id = String(req.params.id);
  const image = req.body?.image;
  let jpg: Buffer | undefined;
  if (image !== null) {
    if (typeof image !== 'string' || image.length > 12_000_000) return res.status(400).json({ error: 'Invalid image size' });
    const data = /^data:image\/(?:jpeg|png|webp);base64,(.+)$/.exec(image);
    if (!data) return res.status(400).json({ error: 'Choose a JPEG, PNG or WebP image' });
    try {
      const input = sharp(Buffer.from(data[1], 'base64'), { limitInputPixels: 40_000_000 });
      if (!['jpeg', 'png', 'webp'].includes((await input.metadata()).format)) throw new Error();
      jpg = await input.rotate().resize(640, 640).jpeg({ quality: 88 }).toBuffer();
    } catch { return res.status(400).json({ error: 'Cannot read this image' }); }
  }
  if (!evalCollections(true).some(c => c.id === id)) return res.status(404).json({ error: 'Collection not found' });
  const ov = collectionsRepo.data.overrides[id] ??= {};
  if (jpg) {
    fs.mkdirSync(coverDir, { recursive: true });
    fs.writeFileSync(coverFile(id) + '.tmp', jpg);
    fs.renameSync(coverFile(id) + '.tmp', coverFile(id));
    ov.coverVersion = Date.now();
  } else {
    fs.rmSync(coverFile(id), { force: true });
    delete ov.coverVersion;
  }
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true });
});
/** Labs: AI-generated cover — LLM picks the palette/motif; artist-focused
 *  collections composite the artist photo, others get themed gradient art. */
app.post('/api/collections/:id/cover/ai', requirePin, async (req, res) => {
  if (!llmLabOn('coverart')) return res.status(403).json({ error: 'Enable Labs → AI cover art and the AI assistant first' });
  const col = evalCollections(true).find(c => c.id === req.params.id);
  if (!col) return res.status(404).json({ error: 'Collection not found' });
  // dominant artist / genre across member songs
  const artists = new Map<string, number>();
  const genres = new Map<string, number>();
  for (const id of col.songIds) {
    const s = library.song(id);
    if (!s) continue;
    const a = s.artist?.trim();
    if (a) {
      const p = primaryArtist(a);
      artists.set(p, (artists.get(p) ?? 0) + 1);
    }
    for (const g of (s.genre ?? '').split(/[,;/]/).map(g => g.trim()).filter(Boolean))
      genres.set(g, (genres.get(g) ?? 0) + 1);
  }
  const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  const [topArtist, artistCount = 0] = top(artists) ?? [];
  const genre = top(genres)?.[0];
  // photo covers for collections actually named after the artist — even 1–2 song
  // artist shelves like "BTS" or "S Club 7" qualify when the name matches
  const fallbackArtist = col.id.startsWith('auto:artist:')
    ? col.name.replace(/\s+(essentials|hits|classics|best of|collection)$/i, '').trim()
    : null;
  const artist = topArtist && artistCount >= Math.max(1, Math.ceil(col.songIds.length * 0.4)) && isArtistCollection(col.name, topArtist)
    ? topArtist
    : fallbackArtist || null;

  let spec = fallbackSpec(col.name);
  try {
    const reply = await llmChat([
      { role: 'system', content: 'You design square cover art for karaoke song collections. Reply with ONLY a JSON object: {"bg1":"#rrggbb","bg2":"#rrggbb","accent":"#rrggbb","motif":"one or two glyphs like ♪ ★ ♥ ⚡","kicker":"short uppercase tag like COLLECTION or DUETS"}. Two-color gradient bg, accent for the motif.' },
      { role: 'user', content: `Collection "${col.name}"${artist ? ` — songs by ${artist}` : ''}${genre ? ` — mostly ${genre}` : ''}${artist ? ' — palette should suit an artist-photo cover' : ''}.` },
    ], 200);
    spec = sanitizeSpec(llmJson(reply), col.name);
  } catch { /* deterministic fallback still produces a cover */ }

  const reqTemplate = typeof (req.body as { template?: unknown } | undefined)?.template === 'string'
    ? String((req.body as { template?: string }).template)
    : 'auto';
  spec = applyTemplateSpec(spec, reqTemplate);
  const quality = scoreCoverSpec(spec);

  let artistImage: Buffer | null = null;
  let artistLogo: Buffer | null = null;
  if (artist) {
    const altArtist = /^the\s+/i.test(artist) ? artist.replace(/^the\s+/i, '').trim() : `The ${artist}`;
    const [imgUrl, logoUrl] = await Promise.all([
      lookupArtistImage(artist).catch(() => null).then(u => u ?? lookupArtistImage(altArtist).catch(() => null)),
      lookupArtistLogo(artist).catch(() => null).then(u => u ?? lookupArtistLogo(altArtist).catch(() => null)),
    ]);
    await Promise.all([
      imgUrl ? fetch(imgUrl, { headers: { 'User-Agent': ARTIST_UA, Accept: 'image/*' }, signal: AbortSignal.timeout(15_000) })
        .then(async r => {
          if (r.ok && (r.headers.get('content-type') ?? '').startsWith('image/')) {
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 500 && buf.length < 10_000_000) artistImage = buf;
          }
        }).catch(() => {}) : Promise.resolve(),
      logoUrl ? fetch(logoUrl, { headers: { 'User-Agent': ARTIST_UA, Accept: 'image/*' }, signal: AbortSignal.timeout(10_000) })
        .then(async r => {
          if (r.ok && (r.headers.get('content-type') ?? '').startsWith('image/')) {
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 500 && buf.length < 5_000_000) artistLogo = buf;
          }
        }).catch(() => {}) : Promise.resolve(),
    ]);
  }
  try {
    const jpg = await renderCover({ name: col.name, spec, artistImage, artistLogo });
    fs.mkdirSync(coverDir, { recursive: true });
    const target = coverFile(col.id);
    if (fs.existsSync(target)) {
      try { fs.copyFileSync(target, target + '.prev'); } catch { /* best-effort history */ }
    }
    fs.writeFileSync(target + '.tmp', jpg);
    fs.renameSync(target + '.tmp', target);
    const ov = collectionsRepo.data.overrides[col.id] ??= {};
    ov.coverVersion = Date.now();
    collectionsRepo.save();
    pushCollections();
    res.json({ ok: true, coverVersion: ov.coverVersion, artist: artist ?? null, hasLogo: Boolean(artistLogo), quality, canRestore: fs.existsSync(target + '.prev') });
  } catch (e) {
    res.status(502).json({ error: `cover render failed: ${(e as Error).message}` });
  }
});
app.post('/api/collections/:id/cover/restore', requirePin, (req, res) => {
  const id = String(req.params.id);
  const target = coverFile(id);
  const prev = target + '.prev';
  if (!fs.existsSync(prev)) return res.status(404).json({ error: 'No previous cover to restore' });
  const tmp = target + '.tmp';
  fs.copyFileSync(prev, tmp);
  fs.renameSync(tmp, target);
  fs.rmSync(prev, { force: true });
  const ov = collectionsRepo.data.overrides[id] ??= {};
  ov.coverVersion = Date.now();
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, coverVersion: ov.coverVersion });
});
app.get('/api/collections', (req, res) => {
  const manage = req.query.manage === '1';
  const cols = evalCollections(manage).map(c => ({
    ...c,
    count: c.songIds.length,
    covers: c.songIds.filter(id => library.song(id)?.hasCover).slice(0, 4),
  }));
  res.json({ collections: cols, ...(manage ? { generators: collectionsRepo.data.generators } : {}) });
});
app.get('/api/collections/bulk-export.upl', (req, res) => {
  const rawIds = Array.isArray(req.query.id) ? req.query.id : [req.query.id];
  const ids = rawIds.map(id => String(id ?? '')).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'select at least one collection' });
  const byId = new Map(evalCollections(true).map(c => [c.id, c]));
  const songIds = [...new Set(ids.flatMap(id => byId.get(id)?.songIds ?? []))];
  const entries = songIds
    .map(id => library.song(id))
    .filter((s): s is NonNullable<typeof s> => !!s)
    .map(s => ({ artist: s.artist, title: s.title }));
  if (!entries.length) return res.status(400).json({ error: 'selected collections have no songs to export' });
  const name = String(req.query.name ?? 'UQ Collections').trim().slice(0, 60) || 'UQ Collections';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${playlistFileName(name)}"`);
  res.send(serializePlaylist(name, true, entries));
});
app.get('/api/collections/:id/songs', (req, res) => {
  const col = evalCollections().find(c => c.id === req.params.id);
  if (!col) return res.status(404).json({ error: 'collection not found' });
  res.json({ collection: col, songs: col.songIds.map(id => publicSong(library.song(id) ?? null)).filter(Boolean) });
});
app.post('/api/collections', requirePin, (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name required' });
  const kind = b.kind === 'pack' ? 'pack' : b.kind === 'manual' ? 'manual' : 'auto';
  const col: Collection = {
    id: `custom:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    kind,
    ...(typeof b.icon === 'string' ? { icon: b.icon.slice(0, 40) } : {}),
    ...(b.match === 'any' ? { match: 'any' as const } : {}),
    ...(typeof b.minSongs === 'number' ? { minSongs: Math.max(0, Math.min(50, Math.round(b.minSongs))) } : {}),
    ...(isCollectionSort(b.sort) ? { sort: b.sort } : {}),
  };
  if (kind === 'auto') {
    const rules = Array.isArray(b.rules) ? b.rules.filter((r: { field?: string; op?: string }) =>
      r && COLLECTION_FIELDS.has(String(r.field)) && COLLECTION_OPS.has(String(r.op))) : [];
    if (!rules.length) return res.status(400).json({ error: 'at least one valid rule required' });
    col.rules = rules.slice(0, 12).map((r: { field: string; op: string; value: unknown }) => ({
      field: r.field, op: r.op,
      value: Array.isArray(r.value) ? r.value.slice(0, 30) : (typeof r.value === 'boolean' || typeof r.value === 'number' ? r.value : String(r.value).slice(0, 120)),
    })) as Collection['rules'];
  } else if (kind === 'pack') {
    const entries = Array.isArray(b.entries) ? b.entries.map((e: unknown) => String(e).slice(0, 220)).filter((e: string) => e.includes(':')) : [];
    if (!entries.length) return res.status(400).json({ error: 'entries like "Artist : Title" required' });
    col.entries = entries.slice(0, 500);
  } else {
    const ids: string[] = Array.isArray(b.songIds) ? b.songIds.map((x: unknown) => String(x)) : [];
    col.songIds = ids.filter(id => library.song(id));
  }
  collectionsRepo.data.collections.push(col);
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, collection: evalCollections().find(c => c.id === col.id) ?? col });
});
app.patch('/api/collections/settings/generators', requirePin, (req, res) => {
  const b = req.body ?? {};
  for (const key of ['decades', 'genres', 'languages', 'artists'] as const) {
    if (typeof b[key] === 'boolean') collectionsRepo.data.generators[key] = b[key];
  }
  if (typeof b.hideAllArtists === 'boolean') {
    for (const col of evalCollections(true).filter(c => c.generator === 'artists')) {
      const ov = collectionsRepo.data.overrides[col.id] ??= {};
      ov.hidden = b.hideAllArtists;
    }
    collectionsRepo.data.generators.artists = !b.hideAllArtists;
  }
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, generators: collectionsRepo.data.generators });
});
app.patch('/api/collections/bulk', requirePin, (req, res) => {
  const b = req.body ?? {};
  const ids: string[] = [...new Set<string>((Array.isArray(b.ids) ? b.ids : []).map((id: unknown) => String(id)))].slice(0, 200);
  if (!ids.length) return res.status(400).json({ error: 'select at least one collection' });
  const action = String(b.action ?? '');
  const available = new Set(evalCollections(true).map(c => c.id));
  const targets = ids.filter(id => available.has(id));

  if (action === 'hide' || action === 'pin') {
    const value = b.value !== false;
    for (const id of targets) {
      const ov = collectionsRepo.data.overrides[id] ??= {};
      if (action === 'hide') ov.hidden = value;
      else ov.pinned = value;
    }
  } else if (action === 'delete') {
    let deleted = 0;
    for (const id of targets) {
      const index = collectionsRepo.data.collections.findIndex(c => c.id === id);
      if (index < 0) continue;
      if (collectionsRepo.data.overrides[id]?.coverVersion) fs.rmSync(coverFile(id), { force: true });
      collectionsRepo.data.collections.splice(index, 1);
      delete collectionsRepo.data.overrides[id];
      deleted++;
    }
    collectionsRepo.save();
    pushCollections();
    return res.json({ ok: true, changed: deleted, skipped: targets.length - deleted });
  } else if (action === 'merge') {
    const name = String(b.name ?? '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'name required for merged collection' });
    const selected = evalCollections(true).filter(c => targets.includes(c.id));
    if (!selected.length) return res.status(404).json({ error: 'selected collections not found' });
    const songIds = [...new Set(selected.flatMap(c => c.songIds))];
    const merged: Collection = {
      id: `custom:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name, kind: 'manual', songIds, minSongs: 1, sort: 'curated',
    };
    collectionsRepo.data.collections.push(merged);
    collectionsRepo.save();
    pushCollections();
    return res.json({ ok: true, changed: 1, collection: evalCollections(true).find(c => c.id === merged.id) ?? null });
  } else {
    return res.status(400).json({ error: 'unsupported bulk action' });
  }
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, changed: targets.length, skipped: ids.length - targets.length });
});
app.patch('/api/collections/:id', requirePin, (req, res) => {
  const id = String(req.params.id);
  const b = req.body ?? {};
  const custom = collectionsRepo.data.collections.find(c => c.id === id);
  const ov = collectionsRepo.data.overrides[id] ??= {};
  if (b.sort === null) delete ov.sort;
  else if (isCollectionSort(b.sort)) ov.sort = b.sort;
  if (typeof b.pinned === 'boolean') ov.pinned = b.pinned;
  if (typeof b.hidden === 'boolean') ov.hidden = b.hidden;
  if (typeof b.name === 'string' && b.name.trim()) ov.name = b.name.trim().slice(0, 60);
  if (Array.isArray(b.add)) ov.add = [...new Set([...(ov.add ?? []), ...b.add.map((x: unknown) => String(x))])].filter(sid => library.song(sid)).slice(0, 500);
  if (Array.isArray(b.remove)) ov.remove = [...new Set([...(ov.remove ?? []), ...b.remove.map((x: unknown) => String(x))])].slice(0, 500);
  if (Array.isArray(b.unremove)) ov.remove = (ov.remove ?? []).filter(sid => !b.unremove.includes(sid));
  if (Array.isArray(b.unadd)) ov.add = (ov.add ?? []).filter(sid => !b.unadd.includes(sid));
  if (custom) {
    if (b.rules && custom.kind === 'auto') {
      const rules = b.rules.filter((r: { field?: string; op?: string }) => r && COLLECTION_FIELDS.has(String(r.field)) && COLLECTION_OPS.has(String(r.op)));
      if (rules.length) custom.rules = rules;
    }
    if (Array.isArray(b.songIds) && custom.kind === 'manual') custom.songIds = b.songIds.map((x: unknown) => String(x)).filter((sid: string) => library.song(sid));
    if (Array.isArray(b.entries) && custom.kind === 'pack') custom.entries = b.entries.map((e: unknown) => String(e).slice(0, 220)).filter((e: string) => e.includes(':'));
    if (typeof b.name === 'string' && b.name.trim()) { custom.name = b.name.trim().slice(0, 60); delete ov.name; }
  }
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true, collection: evalCollections().find(c => c.id === id) ?? null });
});
app.delete('/api/collections/:id', requirePin, (req, res) => {
  const id = String(req.params.id);
  const i = collectionsRepo.data.collections.findIndex(c => c.id === id);
  if (i === -1) return res.status(404).json({ error: 'only custom collections can be deleted — hide generated ones instead' });
  if (collectionsRepo.data.overrides[id]?.coverVersion) fs.rmSync(coverFile(id), { force: true });
  collectionsRepo.data.collections.splice(i, 1);
  delete collectionsRepo.data.overrides[id];
  collectionsRepo.save();
  pushCollections();
  res.json({ ok: true });
});
app.post('/api/collections/import', requirePin, (req, res) => {
  const b = req.body ?? {};
  const text = String(b.text ?? '');
  const entries = text.split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && l.includes(':'));
  if (!entries.length) return res.status(400).json({ error: 'no "Artist : Title" lines found' });
  const name = String(b.name ?? 'Imported Pack').trim().slice(0, 60) || 'Imported Pack';
  const col: Collection = {
    id: `pack:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name, kind: 'pack', entries: entries.slice(0, 500),
  };
  collectionsRepo.data.collections.push(col);
  collectionsRepo.save();
  pushCollections();
  const direct = evalCollection(col, collectionCtx());
  const evaluated = evalCollections().find(c => c.id === col.id);
  res.json({
    ok: true,
    collection: evaluated ?? { ...col, songIds: [...direct.ids], matched: direct.matched, pinned: false, custom: true },
    total: entries.length,
    matched: direct.matched ?? 0,
    visible: !!evaluated,
  });
});
app.get('/api/collections/:id/export.upl', (req, res) => {
  const col = collectionsRepo.data.collections.find(c => c.id === req.params.id);
  const evaluated = evalCollections().find(c => c.id === req.params.id);
  if (!col && !evaluated) return res.status(404).json({ error: 'not found' });
  const entries = (evaluated?.songIds ?? [])
    .map(id => library.song(id))
    .filter((s): s is NonNullable<typeof s> => !!s)
    .map(s => ({ artist: s.artist, title: s.title }));
  const name = col?.name ?? evaluated?.name ?? 'collection';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${playlistFileName(name)}"`);
  res.send(serializePlaylist(name, false, entries));
});
app.get('/api/collections/suggest', (_req, res) => {
  const c = collectionCtx();
  const byDecade = new Map<string, number>();
  const byArtist = new Map<string, { n: number; label: string }>();
  const byGenre = new Map<string, { n: number; label: string }>();
  for (const s of c.songs) {
    if (/^\d{4}$/.test(s.year || '')) {
      const d = `${Math.floor(Number(s.year) / 10) * 10}s`;
      byDecade.set(d, (byDecade.get(d) ?? 0) + 1);
    }
    const a = normArtist(s.artist);
    if (a) { const e = byArtist.get(a) ?? { n: 0, label: s.artist.trim() }; e.n++; byArtist.set(a, e); }
    for (const g of (s.genre || '').split(/[,;]/).map(x => x.trim()).filter(Boolean)) {
      const k = genreKey(g);
      const e = byGenre.get(k) ?? { n: 0, label: g }; e.n++; byGenre.set(k, e);
    }
  }
  const suggestions = [
    ...[...byDecade.entries()].map(([d, n]) => ({ type: 'decade', label: `${d} Classics`, count: n, id: `auto:decade:${d}` })),
    ...[...byArtist.entries()].map(([a, e]) => ({ type: 'artist', label: `${e.label} Essentials`, count: e.n, id: `auto:artist:${a}` })),
    ...[...byGenre.entries()].map(([g, e]) => ({ type: 'genre', label: e.label, count: e.n, id: `auto:genre:${g}` })),
  ].sort((a, b) => b.count - a.count).slice(0, 24);
  res.json({ suggestions });
});
app.get('/api/memories', (_req, res) => {
  if (!labOn('photos')) return res.json({ items: [] });
  try {
    const items = fs.readdirSync(MEMORIES_DIR).filter(f => f.endsWith('.jpg')).sort()
      .map(f => `/api/memories/${f}`);
    res.json({ items });
  } catch { res.json({ items: [] }); }
});
app.get('/api/memories/:file', (req, res) => {
  if (!labOn('photos')) return res.status(403).json({ error: 'off' });
  const f = path.basename(String(req.params.file));
  const p = path.join(MEMORIES_DIR, f);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'not found' });
  res.type('image/jpeg').send(fs.readFileSync(p));
});
app.post('/api/memories', requirePin, (req, res) => {
  if (!labOn('photos')) return res.status(403).json({ error: 'Photo memories is off (Settings → Labs)' });
  const data = String(req.body?.image ?? '');
  const m = /^data:image\/jpeg;base64,(.+)$/.exec(data);
  if (!m) return res.status(400).json({ error: 'jpeg data URL required' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 500 || buf.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'bad size' });
  fs.mkdirSync(MEMORIES_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEMORIES_DIR, `mem-${Date.now()}.jpg`), buf);
  pruneMemories();
  res.json({ ok: true });
});

}
