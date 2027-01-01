import type { StudioProject } from './types.js';
// Routes extracted from server/index.ts — verbatim move, no functional change.
import { decodeUlt } from '../encoding.js';
import * as importer from '../importer.js';
import { resolveMedia } from '../media.js';
import { state } from '../state.js';
import { listRenderJobs, newRenderJob, renderJobBusy, runInstrumentalRender, runVideoRender, type RenderJob } from '../studioRender.js';
import { cancelStudioJob, jobCancelled, listStudioJobs, newStudioJob, patchJob, setStudioJobEmit } from '../studioJobs.js';
import { requestStems, stemJobStatus, stemSet, stemsAvailable } from '../stems.js';
import { backupOriginal, updateUltTags } from '../ult.js';
import { defaultTimeline, migrateTimeline, seedMediaClips } from '../../web/src/studioTimeline.js';
import { beatToSec } from '../../web/src/chartUtils.js';
import { measureLoudness } from '../loudness.js';
import { unzipEntries, zipBuild, type ZipEntry } from '../zip.js';
import express from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createStudioAuthMiddleware } from '../studioAuth.js';
import { createIntakeManager, parseMultipartFile } from '../studioIntake.js';
import { buildAiTidySuggestions, lookupLrclibForIntake } from '../studioAutofill.js';
import type { RouteDeps } from '../index.js';

/** Cached multi-resolution waveform overview — one ffmpeg decode per
 *  audio file at canonical 4096 buckets, lower-resolution requests are
 *  max-pooled down from the cache so the client can paint a coarse wave
 *  instantly and upgrade without re-decoding. */
const PEAK_BUCKETS = 4096;
const peaksCacheDir = (dataDir: string) => path.join(dataDir, 'studio-peaks');
const peaksKey = (file: string, layer: string): string | null => {
  try {
    const st = fs.statSync(file);
    return crypto.createHash('sha1').update(`${file}|${st.mtimeMs}|${st.size}|${layer}`).digest('hex');
  } catch { return null; }
};

interface PeaksPayload { mid: number[]; side: number[]; dur: number; buckets: number }

const peaksInflight = new Map<string, Promise<PeaksPayload | null>>();

function decodePeaksFfmpeg(file: string): Promise<PeaksPayload | null> {
  return new Promise(resolve => {
    const child = spawn('ffmpeg', [
      '-v', 'error', '-i', file,
      '-ac', '2', '-ar', '48000', '-f', 'f32le', '-',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 120_000);
    const pcm = child.stdout;
    if (!pcm) { clearTimeout(timer); resolve(null); return; }
    pcm.on('data', (d: Buffer) => chunks.push(d));
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0 || !chunks.length) return resolve(null);
      const buf = Buffer.concat(chunks);
      const frames = Math.floor(buf.length / 8); // stereo f32 pairs
      if (!frames) return resolve(null);
      const f32 = new Float32Array(buf.buffer, buf.byteOffset, frames * 2);
      const mid = Array.from({ length: PEAK_BUCKETS }, () => 0);
      const side = Array.from({ length: PEAK_BUCKETS }, () => 0);
      const per = frames / PEAK_BUCKETS;
      for (let b = 0; b < PEAK_BUCKETS; b++) {
        const s0 = Math.floor(b * per);
        const e0 = Math.min(frames, Math.floor((b + 1) * per));
        let mMax = 0, sMax = 0;
        for (let i = s0; i < e0; i += 4) {
          const l = f32[i * 2], r = f32[i * 2 + 1];
          const m = Math.abs((l + r) * 0.5), sd = Math.abs((l - r) * 0.5);
          if (m > mMax) mMax = m;
          if (sd > sMax) sMax = sd;
        }
        mid[b] = Math.round(mMax * 1000) / 1000;
        side[b] = Math.round(sMax * 1000) / 1000;
      }
      resolve({ mid, side, dur: frames / 48000, buckets: PEAK_BUCKETS });
    });
  });
}

/** Max-pool a canonical peaks record down to fewer buckets. */
export function poolPeaks(p: PeaksPayload, buckets: number): PeaksPayload {
  if (buckets >= p.buckets) return p;
  const per = p.buckets / buckets;
  const pick = (src: number[]) => Array.from({ length: buckets }, (_, b) => {
    let m = 0;
    for (let i = Math.floor(b * per); i < Math.min(p.buckets, Math.floor((b + 1) * per)); i++) if (src[i] > m) m = src[i];
    return m;
  });
  return { ...p, mid: pick(p.mid), side: pick(p.side), buckets };
}

function peaksFor(file: string, layer: string, dataDir: string): Promise<PeaksPayload | null> {
  const key = peaksKey(file, layer);
  if (!key) return Promise.resolve(null);
  const cacheFile = path.join(peaksCacheDir(dataDir), `${key}.json`);
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as PeaksPayload;
    if (cached.buckets === PEAK_BUCKETS) return Promise.resolve(cached);
  } catch { /* miss — compute */ }
  const existing = peaksInflight.get(key);
  if (existing) return existing;
  const job = decodePeaksFfmpeg(file).then(p => {
    peaksInflight.delete(key);
    if (p) {
      try {
        fs.mkdirSync(peaksCacheDir(dataDir), { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify(p));
      } catch { /* cache write is best-effort */ }
    }
    return p;
  });
  peaksInflight.set(key, job);
  return job;
}


export function registerStudioRoutes(d: RouteDeps): void {
const { STUDIO_PROJECTS_DIR, UQ_DATA_DIR, app, broadcastParty, chartFp, config, fileSafe, host, io, labs, library, listStudioProjects, lyricsCache, matchPhrasesToSynced, normLyricWords, probeDurationSec, readStudioProject, requirePin, saveTrashMeta, server, songUltPath, studioIdFor, studioProjectPath, studioSlug, trashMove } = d;
setStudioJobEmit(j => io.emit('studio:job', j));
app.use('/api/studio', createStudioAuthMiddleware());

app.get('/api/studio/projects', (_req, res) => {
  res.json({ projects: listStudioProjects() });
});
// The song's saved mix — Stage reads the Singer bus so a guide-vocal level
// set in Studio is what a singer hears. Newest project linked to the song wins.
app.get('/api/studio/track-mix', (req, res) => {
  const songId = typeof req.query.songId === 'string' ? req.query.songId : '';
  if (!songId) return res.status(400).json({ error: 'songId required' });
  const match = listStudioProjects()
    .filter(p => p.songId === songId)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!match) return res.json({ mix: null });
  const filePath = studioProjectPath(match.id);
  const proj = filePath ? readStudioProject(filePath) : null;
  res.json({ projectId: match.id, mix: proj?.timeline?.mix ?? null, markers: proj?.timeline?.markers ?? [] });
});

/** Per-marker integrated loudness — "does the chorus sit at target while the
 *  verse sags". Sequential ffmpeg slices; the Mix page compares each against
 *  the Master bus target. */
app.get('/api/studio/peaks', async (req, res) => {
  const songId = typeof req.query.song === 'string' ? req.query.song : '';
  const song = songId ? library.song(songId) : null;
  if (!song) return res.status(404).json({ error: 'song not found' });
  const layer = String(req.query.layer ?? 'mix');
  if (!['mix', 'vocals', 'instrumental'].includes(layer))
    return res.status(400).json({ error: 'layer must be mix|vocals|instrumental' });
  const file = resolveMedia(config.songsDir, song, 'audio');
  if (!file) return res.status(404).json({ error: 'song has no audio' });
  let src = file;
  if (layer !== 'mix') {
    const stems = stemSet(UQ_DATA_DIR, song.id, file);
    if (!stems) return res.status(409).json({ error: 'stems not ready' });
    src = layer === 'vocals' ? stems.vocals : stems.instrumental;
  }
  const buckets = Math.min(PEAK_BUCKETS, Math.max(64, parseInt(String(req.query.buckets ?? PEAK_BUCKETS), 10) || PEAK_BUCKETS));
  const p = await peaksFor(src, layer, UQ_DATA_DIR);
  if (!p) return res.status(503).json({ error: 'peaks unavailable — ffmpeg failed or is missing' });
  res.json(poolPeaks(p, buckets));
});

app.get('/api/studio/section-loudness', async (req, res) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
  const filePath = projectId ? studioProjectPath(projectId) : null;
  const proj = filePath ? readStudioProject(filePath) : null;
  if (!proj) return res.status(404).json({ error: 'project not found' });
  const song = proj.songId ? library.song(proj.songId) : null;
  const ultPath = song ? songUltPath(song.id) : null;
  const audioPath = song?.hasAudio && song.audio && ultPath ? path.join(path.dirname(ultPath), song.audio) : null;
  if (!audioPath || !fs.existsSync(audioPath)) return res.status(400).json({ error: 'song has no audio file' });
  const sections: { id: string; label: string; startS: number; endS: number; lufs: number | null; peakDb: number | null }[] = [];
  const markers = [...(proj.timeline?.markers ?? [])].sort((a, b) => a.startBeat - b.startBeat);
  const job = newStudioJob('section-loudness', `Section loudness — ${proj.name}`, { projectId });
  patchJob(job, { status: 'running', pct: 0 });
  let i = 0;
  for (const m of markers) {
    if (jobCancelled(job)) {
      patchJob(job, { status: 'cancelled' });
      return res.status(409).json({ error: 'cancelled', sections });
    }
    const startS = beatToSec(m.startBeat, proj.bpm, proj.gapMs);
    const endS = Math.max(startS + 0.5, beatToSec(m.endBeat, proj.bpm, proj.gapMs));
    patchJob(job, { detail: m.label });
    const l = await measureLoudness(audioPath, { ss: startS, t: endS - startS });
    sections.push({ id: m.id, label: m.label, startS, endS, lufs: l?.lufs ?? null, peakDb: l?.peakDb ?? null });
    patchJob(job, { pct: Math.round(++i / markers.length * 100) });
  }
  patchJob(job, { status: 'done', pct: 100 });
  res.json({ sections });
});

// ---- Unified jobs tray (PR6) — one list over render/stem/auto-chart/
// section-loudness jobs, plus a single cancel route.
app.get('/api/studio/jobs', (_req, res) => {
  res.json({ jobs: listStudioJobs() });
});
app.post('/api/studio/jobs/cancel', requirePin, (req, res) => {
  const id = String(req.body?.id ?? '');
  if (!id) return res.status(400).json({ error: 'id required' });
  if (!cancelStudioJob(id)) return res.status(409).json({ error: 'job not found or already finished' });
  res.json({ ok: true });
});
app.post('/api/studio/projects', async (req, res) => {
  const { name, folder, songId } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name required' });
  const proj: StudioProject = {
    v: 1,
    name: name.trim().slice(0, 120),
    folder: typeof folder === 'string' ? folder.trim().slice(0, 80) : '',
    songId: typeof songId === 'string' && library.song(songId) ? songId : null,
    bpm: 120, gapMs: 0,
    duet: false, duetP1: 'P1', duetP2: 'P2',
    meta: {}, phrases: [],
    createdAt: Date.now(), updatedAt: Date.now(),
    timeline: defaultTimeline({}),
  };
  // Seed from the linked song's chart when one is given.
  if (proj.songId) {
    const ultPath = songUltPath(proj.songId);
    if (ultPath && fs.existsSync(ultPath)) {
      try {
        const s = library.song(proj.songId)!;
        const audioPath = s.hasAudio && s.audio ? path.join(path.dirname(ultPath), s.audio) : null;
        const probed = audioPath && fs.existsSync(audioPath) ? await probeDurationSec(audioPath) : null;
        const parsed = importer.parseUltToStructured(decodeUlt(fs.readFileSync(ultPath)), {
          durationS: probed ?? (s.lengthMs ? s.lengthMs / 1000 : undefined),
        });
        proj.bpm = parsed.bpm;
        proj.gapMs = parsed.gapMs;
        proj.duet = parsed.duet;
        proj.duetP1 = parsed.duetP1;
        proj.duetP2 = parsed.duetP2;
        proj.phrases = parsed.phrases;
        const h = parsed.headers;
        proj.meta = { ARTIST: h['ARTIST'] ?? '', TITLE: h['TITLE'] ?? '' };
      } catch { /* start blank */ }
    }
  }
  const id = proj.folder ? `${studioSlug(proj.folder)}/${studioSlug(proj.name)}` : studioSlug(proj.name);
  const filePath = studioProjectPath(id);
  if (!filePath) return res.status(400).json({ error: 'bad name' });
  if (fs.existsSync(filePath)) return res.status(409).json({ error: 'project exists' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(proj, null, 1));
  res.json({ ok: true, id });
});
const intakeManager = createIntakeManager({
  dataDir: UQ_DATA_DIR,
  getSongs: () => library.songs,
  resolveSongPath: song => {
    const full = library.song(song.id);
    return full ? resolveMedia(config.songsDir, full, 'audio') : null;
  },
  resolveUltPath: songId => songUltPath(songId),
  onJobUpdate: job => { io.emit('studio:intake', job); },
});

app.post('/api/studio/projects/intake', express.raw({ type: 'multipart/form-data', limit: '250mb' }), (req, res) => {
  const ct = String(req.headers['content-type'] ?? '');
  if (ct.toLowerCase().startsWith('multipart/form-data')) {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const { file } = parseMultipartFile(body, ct);
    if (!file || !file.data.length) {
      res.status(400).json({ error: 'No audio or video file found in multipart upload' });
      return;
    }
    const job = intakeManager.startUploadIntake(file);
    res.status(202).json({ ok: true, job });
    return;
  }
  const payload = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body))
    ? req.body as { mode?: string; songId?: string; blank?: boolean; txt?: string; name?: string }
    : {};
  const job = intakeManager.startJsonIntake(payload);
  res.status(202).json({ ok: true, job });
});

app.post('/api/studio/projects/intake/lyrics', async (req, res) => {
  const artist = typeof req.body?.artist === 'string' ? req.body.artist : '';
  const title = typeof req.body?.title === 'string' ? req.body.title : '';
  const durationS = typeof req.body?.durationS === 'number' ? req.body.durationS : null;
  if (!title.trim()) {
    res.status(400).json({ error: 'title is required for LRCLIB lookup' });
    return;
  }
  const result = await lookupLrclibForIntake({ artist, title, durationS });
  res.json(result);
});

app.post('/api/studio/projects/intake/ai-tidy', (req, res) => {
  const labsAiEnabled = Boolean(labs.enabled && (labs.cleanup || labs.suggester));
  const out = buildAiTidySuggestions({
    title: typeof req.body?.title === 'string' ? req.body.title : undefined,
    artist: typeof req.body?.artist === 'string' ? req.body.artist : undefined,
    genre: typeof req.body?.genre === 'string' ? req.body.genre : undefined,
    lyricsSample: typeof req.body?.lyricsSample === 'string' ? req.body.lyricsSample : undefined,
    labsAiEnabled,
  });
  if (!out.enabled) {
    res.status(403).json({ error: out.reason, labsDisabled: true });
    return;
  }
  res.json(out.suggestions);
});

app.get('/api/studio/projects/intake/:jobId', (req, res) => {
  const job = intakeManager.getJob(String(req.params.jobId));
  if (!job) { res.status(404).json({ error: 'intake job not found' }); return; }
  res.json({ job });
});

app.get('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  let parsed: StudioProject | null = null;
  try { parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as StudioProject; } catch { /* handled below */ }
  if (!parsed || !Array.isArray(parsed.phrases))
    return res.status(422).json({
      error: 'corrupt project', file: path.basename(filePath),
      fix: 'the project file is not valid JSON — restore from an autosaved draft (Studio → Unsaved drafts) or re-export it',
    });
  // Schema versions past ours: serve the raw record read-only — the user can
  // view it but writes could silently drop fields the newer Studio added.
  if (parsed.v !== 1)
    return res.json({ id: studioIdFor(filePath), project: parsed, readOnly: 'newer-version' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  seedTimelineMedia(proj);
  res.json({ id: studioIdFor(filePath), project: proj });
});

/** Fold the linked song's media into the timeline as clips. #VIDEOGAP/#START/
 *  #END live only in the chart headers (the Song record doesn't carry them),
 *  so they're scraped with tag regexes rather than a full chart parse. */
function seedTimelineMedia(proj: StudioProject): void {
  const song = proj.songId ? library.song(proj.songId) : null;
  if (!song) return;
  const h: Record<string, string> = {};
  const ultPath = songUltPath(song.id);
  if (ultPath && fs.existsSync(ultPath)) {
    try {
      const raw = decodeUlt(fs.readFileSync(ultPath));
      for (const tag of ['VIDEOGAP', 'START', 'END'] as const) {
        const m = new RegExp(`^#${tag}:(.+)$`, 'm').exec(raw);
        if (m) h[tag] = m[1].trim();
      }
    } catch { /* tags stay empty */ }
  }
  const sec = (t: unknown): number | undefined => { const v = parseFloat(String(t ?? '').replace(',', '.')); return Number.isFinite(v) ? v : undefined; };
  if (!proj.timeline) return;
  seedMediaClips(proj.timeline, {
    video: song.video || undefined,
    videoGapSec: sec(h['VIDEOGAP']),
    audio: song.audio || undefined,
    startSec: song.startMs != null ? song.startMs / 1000 : sec(h['START']),
    endSec: song.endMs != null ? song.endMs / 1000 : sec(h['END']),
    durSec: song.lengthMs ? song.lengthMs / 1000 : undefined,
  });
}
app.put('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (typeof b.name === 'string' && b.name.trim()) proj.name = b.name.trim().slice(0, 120);
  if (typeof b.folder === 'string') proj.folder = b.folder.trim().slice(0, 80);
  if (typeof b.songId === 'string' || b.songId === null) proj.songId = typeof b.songId === 'string' && library.song(b.songId) ? b.songId : null;
  if (Number.isFinite(b.bpm)) proj.bpm = Number(b.bpm);
  if (Number.isFinite(b.gapMs)) proj.gapMs = Number(b.gapMs);
  if (typeof b.duet === 'boolean') proj.duet = b.duet;
  if (typeof b.duetP1 === 'string') proj.duetP1 = b.duetP1;
  if (typeof b.duetP2 === 'string') proj.duetP2 = b.duetP2;
  if (b.meta && typeof b.meta === 'object') proj.meta = b.meta as Record<string, string>;
  if (Array.isArray(b.phrases)) proj.phrases = b.phrases as importer.ChartPhrase[];
  if (Array.isArray(b.markers)) {
    proj.markers = (b.markers as Record<string, unknown>[])
      .filter(m => m && Number.isFinite(m.startBeat) && Number.isFinite(m.endBeat))
      .slice(0, 64)
      .map(m => ({
        id: typeof m.id === 'string' && m.id ? m.id : `m-${Math.random().toString(36).slice(2, 8)}`,
        label: String(m.label ?? 'Section').slice(0, 40),
        startBeat: Number(m.startBeat), endBeat: Number(m.endBeat),
        color: String(m.color ?? '#4d8dff').slice(0, 24),
      }));
    if (proj.timeline) proj.timeline.markers = proj.markers;
  }
  if (b.timeline && typeof b.timeline === 'object') {
    proj.timeline = migrateTimeline(b.timeline, { markers: proj.markers });
  }
  if (Array.isArray(b.versions)) {
    proj.versions = (b.versions as Record<string, unknown>[])
      .filter(v => v && Array.isArray(v.phrases))
      .slice(-20)
      .map(v => ({
        id: typeof v.id === 'string' && v.id ? v.id : `v-${Math.random().toString(36).slice(2, 8)}`,
        name: String(v.name ?? 'Version').slice(0, 60),
        at: Number.isFinite(v.at) ? Number(v.at) : Date.now(),
        notes: Number.isFinite(v.notes) ? Number(v.notes) : 0,
        phrases: v.phrases as importer.ChartPhrase[],
        markers: Array.isArray(v.markers) ? v.markers as StudioProject['markers'] : undefined,
      }));
  }
  // "published" flag — the editor sends it right after writing the chart to a
  // library song; we stamp the fingerprint of the chart as published.
  if (b.published === true) proj.publishedFp = chartFp(proj.phrases);
  // quality-gate overrides — "published anyway" with a recorded reason
  if (typeof b.publishOverride === 'string' && b.publishOverride.trim()) {
    (proj.publishGate ??= []).push({ at: Date.now(), reason: b.publishOverride.trim().slice(0, 200) });
  }
  proj.updatedAt = Date.now();
  // Renaming or moving writes a new file and removes the old one. Only do it
  // when the request actually sent a name/folder — autosave PUTs don't, and
  // recomputing the path here broke on case-insensitive filesystems when the
  // on-disk folder casing differed from studioSlug(folder) → permanent 409.
  const wantsMove = typeof b.name === 'string' || typeof b.folder === 'string';
  const id = proj.folder ? `${studioSlug(proj.folder)}/${studioSlug(proj.name)}` : studioSlug(proj.name);
  const nextPath = wantsMove ? studioProjectPath(id) : filePath;
  if (!nextPath) return res.status(400).json({ error: 'bad name' });
  if (nextPath !== filePath) {
    if (fs.existsSync(nextPath)) return res.status(409).json({ error: 'project exists' });
    fs.mkdirSync(path.dirname(nextPath), { recursive: true });
    fs.writeFileSync(nextPath, JSON.stringify(proj, null, 1));
    fs.rmSync(filePath);
    // prune now-empty folder dirs
    let d = path.dirname(filePath);
    while (d !== STUDIO_PROJECTS_DIR && d.startsWith(STUDIO_PROJECTS_DIR)) {
      try { fs.rmdirSync(d); } catch { break; }
      d = path.dirname(d);
    }
  } else {
    fs.writeFileSync(nextPath, JSON.stringify(proj, null, 1));
  }
  res.json({ ok: true, id: nextPath === filePath ? studioIdFor(filePath) : id });
});
app.delete('/api/studio/projects/:id', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  const rel = path.relative(STUDIO_PROJECTS_DIR, filePath);
  try {
    const folder = trashMove(filePath, `proj-${rel.replace(/\.uqs\.json$/, '')}`);
    state.trashMeta[folder] = { kind: 'project', title: proj?.name ?? req.params.id, artist: 'Studio project', rel, deletedAt: Date.now() };
    saveTrashMeta();
  } catch (e) {
    return res.status(500).json({ error: `trash failed: ${(e as Error).message}` });
  }
  let d = path.dirname(filePath);
  while (d !== STUDIO_PROJECTS_DIR && d.startsWith(STUDIO_PROJECTS_DIR)) {
    try { fs.rmdirSync(d); } catch { break; }
    d = path.dirname(d);
  }
  res.json({ ok: true });
});
app.get('/api/studio/projects/:id/export', (req, res) => {
  const filePath = studioProjectPath(req.params.id);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  seedTimelineMedia(proj);
  try {
    const song = proj.songId ? library.song(proj.songId) : null;
    const ultPath = song ? songUltPath(song.id) : null;
    const songDir = ultPath ? path.dirname(ultPath) : null;
    const files: ZipEntry[] = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({
        v: 1, kind: 'uqsp', app: 'UltraQueue Studio', name: proj.name, exportedAt: Date.now(),
      }, null, 1)) },
      { name: 'project.json', data: Buffer.from(JSON.stringify(proj, null, 1)) },
    ];
    const mp3 = song?.audio || 'song.mp3';
    const cover = song?.cover || undefined;
    const video = song?.video || undefined;
    files.push({ name: 'chart.txt', data: Buffer.from(importer.serializeStructuredToUlt({
      artist: proj.meta.ARTIST || song?.artist || 'Unknown',
      title: proj.meta.TITLE || song?.title || proj.name,
      bpm: proj.bpm, gapMs: proj.gapMs, mp3, cover, video,
      year: proj.meta.YEAR, genre: proj.meta.GENRE, language: proj.meta.LANGUAGE,
      edition: proj.meta.EDITION, tags: proj.meta.TAGS, creator: proj.meta.CREATOR, comment: proj.meta.COMMENT,
      duet: proj.duet ? { p1: proj.duetP1, p2: proj.duetP2 } : undefined,
      phrases: proj.phrases,
    })) });
    if (songDir) {
      for (const f of [song?.audio, song?.cover, song?.video]) {
        if (!f) continue;
        const fp = path.join(songDir, f);
        if (path.dirname(fp) === songDir && fs.existsSync(fp)) {
          files.push({ name: `media/${path.basename(f)}`, data: fs.readFileSync(fp) });
        }
      }
    }
    const zip = zipBuild(files);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${studioSlug(proj.name)}.uqsp"`,
      'Content-Length': String(zip.length),
    });
    res.send(zip);
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post('/api/studio/projects/import', requirePin, express.raw({ type: '*/*', limit: '80mb' }), (req, res) => {
  // Row-level failures: every 400 names the member that broke and a suggested fix.
  const fail = (status: number, error: string, file?: string, fix?: string) =>
    res.status(status).json({ error, file, fix });
  const warnings: { file: string; reason: string }[] = [];
  try {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body ?? '');
    if (!body.length) return fail(400, 'empty upload', undefined, 'nothing reached the server — try the export again');
    let entries;
    try { entries = unzipEntries(body); }
    catch (e) {
      const msg = (e as Error).message;
      if (msg.includes('decompressed limit')) return fail(413, msg, undefined, 'archive is too large when unpacked — export without bundled media');
      return fail(400, 'unreadable archive', undefined, 'not a valid zip — export a fresh .uqsp from Studio');
    }
    const projEntry = entries.find(e => e.name === 'project.json');
    if (!projEntry) return fail(400, 'not a .uqsp bundle', 'project.json', 'export the project from Studio — this zip has no project record');
    let proj: StudioProject;
    try { proj = JSON.parse(projEntry.data.toString('utf8')) as StudioProject; }
    catch { return fail(400, 'corrupt project record', 'project.json', 'project.json is not valid JSON — re-export from the source Studio'); }
    if (!proj || proj.v !== 1 || !Array.isArray(proj.phrases)) {
      return fail(400, 'unsupported project record', 'project.json', 'made by an incompatible version — update the exporting Studio');
    }

    // Rebuild the library song when media is bundled and it isn't already here.
    let songId: string | null = typeof proj.songId === 'string' && library.song(proj.songId) ? proj.songId : null;
    const chartEntry = entries.find(e => e.name === 'chart.txt');
    const audioEntry = entries.find(e => /^media\/.+\.(mp3|ogg|m4a|opus|wav|flac)$/i.test(e.name));
    if (!songId && chartEntry && audioEntry) {
      const staging = importer.stagingDir(UQ_DATA_DIR);
      const audioTmp = path.join(staging, `uqsp-audio-${Date.now()}${path.extname(audioEntry.name)}`);
      fs.writeFileSync(audioTmp, audioEntry.data);
      let coverTmp: string | null = null;
      let videoTmp: string | null = null;
      const coverEntry = entries.find(e => /^media\/.+\.(jpe?g|png|webp)$/i.test(e.name));
      const videoEntry = entries.find(e => /^media\/.+\.(mp4|webm|mkv|avi|mov)$/i.test(e.name));
      if (coverEntry) { coverTmp = audioTmp + '.cover' + path.extname(coverEntry.name); fs.writeFileSync(coverTmp, coverEntry.data); }
      if (videoEntry) { videoTmp = audioTmp + '.video' + path.extname(videoEntry.name); fs.writeFileSync(videoTmp, videoEntry.data); }
      // Retarget the chart's media tags at the canonical writeSong filenames.
      let txt = chartEntry.data.toString('utf8');
      txt = txt.replace(/^#MP3:.*$/m, '#MP3:song.mp3');
      if (coverTmp) txt = /^#COVER:.*$/m.test(txt) ? txt.replace(/^#COVER:.*$/m, '#COVER:cover.jpg') : txt.replace(/^(#MP3:.*$)/m, '$1\n#COVER:cover.jpg');
      if (videoTmp) txt = /^#VIDEO:.*$/m.test(txt) ? txt.replace(/^#VIDEO:.*$/m, '#VIDEO:video.mp4') : txt.replace(/^(#MP3:.*$)/m, '$1\n#VIDEO:video.mp4');
      const artist = proj.meta.ARTIST || 'Unknown';
      const title = proj.meta.TITLE || proj.name;
      const dirName = `${artist} - ${title}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (dirName && library.song(dirName)) {
        songId = dirName; // song already in the library — just link it
        for (const t of [audioTmp, coverTmp, videoTmp]) { if (t) fs.rmSync(t, { force: true }); }
      } else {
        const w = importer.writeSong({ songsDir: config.songsDir, artist, title, audioTmp, coverTmp, videoTmp, txt });
        songId = w.id;
        library.scan();
      }
    }

    // Row-level media diagnostics — anything bundled but skipped lands here.
    if (audioEntry && !chartEntry) warnings.push({ file: 'chart.txt', reason: 'missing — bundled audio was skipped (no chart to attach it to)' });
    if (!audioEntry) warnings.push({ file: 'media/', reason: 'no audio bundled — the project opens as a draft without a linked song' });
    for (const e of entries) if (/^media\//.test(e.name) && !e.data.length) warnings.push({ file: e.name, reason: 'empty member — skipped' });

    // Write the project — dedupe the name when a same-path project exists.
    let name = (proj.name || 'Imported project').trim().slice(0, 120);
    let folder = typeof proj.folder === 'string' ? proj.folder.trim().slice(0, 80) : '';
    let id = folder ? `${studioSlug(folder)}/${studioSlug(name)}` : studioSlug(name);
    for (let i = 2; studioProjectPath(id) && fs.existsSync(studioProjectPath(id)!); i++) {
      name = `${(proj.name || 'Imported project').trim().slice(0, 110)} (${i})`;
      id = folder ? `${studioSlug(folder)}/${studioSlug(name)}` : studioSlug(name);
    }
    const filePath = studioProjectPath(id)!;
    const out: StudioProject = {
      v: 1, name, folder, songId,
      bpm: proj.bpm || 120, gapMs: proj.gapMs || 0,
      duet: !!proj.duet, duetP1: proj.duetP1 || 'P1', duetP2: proj.duetP2 || 'P2',
      meta: proj.meta && typeof proj.meta === 'object' ? proj.meta : {},
      phrases: proj.phrases,
      markers: Array.isArray(proj.markers) ? proj.markers : undefined,
      versions: Array.isArray(proj.versions) ? proj.versions : undefined,
      timeline: migrateTimeline(proj.timeline, { markers: proj.markers }),
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(out, null, 1));
    res.json({ ok: true, id, songId, warnings: warnings.length ? warnings : undefined });
  } catch (e) {
    fail(400, `import failed: ${(e as Error).message}`);
  }
});
app.post('/api/studio/lyric-check', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const phrases = Array.isArray(b.phrases) ? b.phrases as importer.ChartPhrase[] : null;
  if (!phrases) return res.status(400).json({ error: 'phrases required' });
  const song = typeof b.songId === 'string' ? library.song(b.songId) : null;
  const meta = (b.meta && typeof b.meta === 'object' ? b.meta : {}) as Record<string, string>;
  const artist = meta.ARTIST || song?.artist || '';
  const title = meta.TITLE || song?.title || '';
  const bpm = Math.max(50, Math.min(300, Number(b.bpm) || 120));
  const gapMs = Number(b.gapMs) || 0;
  const spb = 60 / (bpm * 16);
  const toS = (beat: number) => gapMs / 1000 + beat * spb;

  interface Finding {
    kind: 'missing-line' | 'text-mismatch' | 'off-time' | 'unmatched-phrase' | 'low-confidence';
    sec: number; phraseIdx?: number; text: string; detail?: string; refText?: string;
  }
  const findings: Finding[] = [];

  // Low-confidence notes — reference-independent, always checked.
  phrases.forEach((ph, pi) => ph.notes.forEach(n => {
    if (n.confidence != null && n.confidence < 0.65) {
      findings.push({ kind: 'low-confidence', sec: toS(n.start), phraseIdx: pi, text: n.text || '(note)', detail: `confidence ${(n.confidence * 100).toFixed(0)}%` });
    }
  }));

  if (!artist || !title) {
    return res.json({ source: 'none', reason: 'no artist/title to look up', findings });
  }
  try {
    const durationS = Number(b.durationS) || (song?.lengthMs ? song.lengthMs / 1000 : undefined) || 200;
    const auto = await importer.fetchAutoLyrics({
      artist, title, album: meta.ALBUM || song?.album, durationS,
      tmpDir: importer.stagingDir(UQ_DATA_DIR),
    });
    const synced = auto.synced ? auto.lines.filter(l => l.startS != null && l.text.trim().length > 1) : [];
    if (!synced.length) return res.json({ source: 'none', reason: 'no synced lyrics found', findings });

    const matches = matchPhrasesToSynced(phrases, synced);
    const matchedLines = new Set(matches.map(m => m.lineIdx));
    const matchedPhrases = new Set(matches.map(m => m.phraseIdx));

    // Lines the reference has that the chart doesn't → likely missing lines.
    synced.forEach((l, li) => {
      if (!matchedLines.has(li)) {
        findings.push({ kind: 'missing-line', sec: l.startS!, text: l.text.trim(), detail: 'reference lyric has no chart line here' });
      }
    });

    for (const m of matches) {
      const ph = phrases[m.phraseIdx];
      const chartText = ph.notes.map(n => n.text).join('').trim();
      // Words present but clearly different text → inaccurate line.
      if (m.score < 0.9) {
        findings.push({ kind: 'text-mismatch', sec: toS(m.beat), phraseIdx: m.phraseIdx, text: chartText, refText: m.text, detail: `word match ${(m.score * 100).toFixed(0)}%` });
      }
      // Matched but starts notably early/late → timing drift.
      const drift = toS(m.beat) - m.refS;
      if (Math.abs(drift) > 0.45) {
        findings.push({ kind: 'off-time', sec: toS(m.beat), phraseIdx: m.phraseIdx, text: chartText, detail: `${drift > 0 ? '+' : ''}${drift.toFixed(1)}s vs reference` });
      }
    }

    // Phrases with real words that matched nothing → possibly wrong/duplicated lines.
    phrases.forEach((ph, pi) => {
      if (!ph.notes.length || matchedPhrases.has(pi)) return;
      const text = ph.notes.map(n => n.text).join('').trim();
      if (normLyricWords(text).length < 2) return; // melisma/hums — fine
      findings.push({ kind: 'unmatched-phrase', sec: toS(ph.notes[0].start), phraseIdx: pi, text, detail: 'no matching line in reference lyrics' });
    });

    findings.sort((a, b) => a.sec - b.sec);
    res.json({ source: auto.source || 'lrclib', findings });
  } catch (e) {
    res.status(502).json({ error: `lyric lookup failed: ${(e as Error).message}`, findings });
  }
});
app.get('/api/studio/stems/:songId', async (req, res) => {
  const song = library.song(String(req.params.songId));
  if (!song) return res.status(404).json({ error: 'song not found' });
  const file = resolveMedia(config.songsDir, song, 'audio');
  res.json({
    available: await stemsAvailable(),
    ready: !!(file && stemSet(UQ_DATA_DIR, song.id, file)),
    job: stemJobStatus(song.id),
  });
});
app.post('/api/studio/stems', requirePin, async (req, res) => {
  const song = library.song(String(req.body?.songId ?? ''));
  if (!song) return res.status(404).json({ error: 'song not found' });
  if (!(await stemsAvailable())) return res.status(503).json({ error: 'demucs not installed on the host' });
  const file = resolveMedia(config.songsDir, song, 'audio');
  if (!file) return res.status(404).json({ error: 'audio not found' });
  res.json({ ok: true, job: requestStems(UQ_DATA_DIR, song.id, file) });
});

// ---- Publish renders (PR5) — ffmpeg flattens the edit list on publish only;
// the project keeps its non-destructive clips. Jobs push over 'studio:render'.
app.get('/api/studio/render-jobs', (_req, res) => {
  res.json({ jobs: listRenderJobs() });
});

app.post('/api/studio/projects/:id/render', requirePin, async (req, res) => {
  const filePath = studioProjectPath(String(req.params.id));
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'project not found' });
  const proj = readStudioProject(filePath);
  if (!proj) return res.status(500).json({ error: 'corrupt project' });
  const kind = req.body?.kind === 'instrumental' ? 'instrumental' : 'video';
  const songId = proj.songId;
  if (!songId) return res.status(400).json({ error: 'project is not linked to a library song' });
  const s = library.song(songId);
  const ultPath = songUltPath(songId);
  if (!s || !ultPath) return res.status(404).json({ error: 'song not found' });
  if (renderJobBusy(songId, kind)) return res.status(409).json({ error: `${kind} render already running` });
  const dir = path.dirname(ultPath);
  proj.timeline = migrateTimeline(proj.timeline, {});
  seedTimelineMedia(proj); // fold song media in for projects never opened on Video
  const tl = proj.timeline;
  const job = newRenderJob(kind, String(req.params.id), songId,
    `${proj.name} — ${kind === 'video' ? 'flattened video' : 'instrumental mp3'}`);
  const emit = (j: RenderJob) => io.emit('studio:render', j);
  res.status(202).json({ ok: true, job });
  if (kind === 'video') {
    void runVideoRender({ emit }, job, tl, dir, s.audio ?? null, s.cover ? path.join(dir, s.cover) : null,
      { ultPath: req.body?.attachVideo === false ? null : ultPath },
      tags => {
        backupOriginal(ultPath);
        if (!updateUltTags(ultPath, tags)) return;
        lyricsCache.delete(songId);
        library.scan();
        broadcastParty();
        io.emit('library:updated', { ids: [songId] });
      });
  } else {
    const audioFile = s.audio;
    if (!audioFile) { job.status = 'failed'; job.error = 'song has no audio'; emit(job); return; }
    const stems = stemSet(UQ_DATA_DIR, songId, resolveMedia(config.songsDir, s, 'audio') ?? '');
    const targetLufs = Number.isFinite(Number(req.body?.targetLufs))
      ? Math.max(-60, Math.min(0, Number(req.body.targetLufs)))
      : (tl.mix.buses.find(b => b.id === 'master')?.targetLufs ?? -14);
    const base = fileSafe(path.basename(audioFile, path.extname(audioFile))) || 'audio';
    void runInstrumentalRender({ emit }, job, dir, audioFile, stems?.instrumental ?? null,
      targetLufs, `${base}-instrumental.mp3`);
  }
});

}
