// Routes extracted from server/index.ts — verbatim move, no functional change.
import { state } from '../state.js';
import type { Song } from '../types.js';
import { REPO_URL, checkUpdates, installUpdate, rollbackInfo, rollbackUpdate, updateJob } from '../updates.js';
import fs from 'node:fs';
import path from 'node:path';
import { keychainDelete, keychainGet, keychainSet } from '../keychain.js';
import { createHash } from 'node:crypto';
import type { RouteDeps } from '../index.js';

export function registerSettingsRoutes(d: RouteDeps): void {
const { APP_VERSION, AVATARS_DIR, BACKUP_PARTS, COLLECTION_ART_DIR, ELEVENLABS_VOICES, LAN_JOIN_ENABLED, UQ_DATA_DIR, app, broadcastParty, buildBackupBundle, collectionsRepo, diagLog, elevenLabsConfig, evalCollections, getElevenLabsApiKey, host, integrations, io, labOn, labs, library, llmChat, llmConfig, llmJson, llmLabOn, party, pickSummary, players, publicSong, pushSubs, relayConfig, requirePin, roulettePick, runAutoBackup, saveAutoQueue, savePushSubs, server, settingsPath, stageRoom, store, storeConfig, usdb, usdxScores, writeJoinFile } = d;

app.get('/api/updates', async (req, res) => {
  const check = await checkUpdates(req.query.force === '1');
  res.json({ ...check, repo: REPO_URL, job: updateJob(), rollback: rollbackInfo(), auto: state.autoUpdate });
});

app.post('/api/updates/install', requirePin, async (_req, res) => {
  const r = await installUpdate();
  res.status(r.started || r.error === 'already-running' ? 200 : 500).json(r);
});

app.post('/api/updates/rollback', requirePin, async (_req, res) => {
  const r = await rollbackUpdate();
  res.status(r.started || r.error === 'already-running' ? 200 : 500).json(r);
});

app.get('/api/diagnostics', (_req, res) => {
  const snap = stageRoom.snapshot();
  const byId = new Map(evalCollections(true).map(c => [c.id, c]));
  const missingArt: { id: string; name: string; coverVersion: number }[] = [];
  let artTracked = 0;
  for (const [id, ov] of Object.entries(collectionsRepo.data.overrides ?? {})) {
    if (!ov?.coverVersion) continue;
    artTracked++;
    const file = path.join(COLLECTION_ART_DIR, createHash('sha256').update(id).digest('hex') + '.jpg');
    if (!fs.existsSync(file)) missingArt.push({ id, name: byId.get(id)?.name ?? id, coverVersion: ov.coverVersion });
  }
  let artFiles = 0;
  try { artFiles = fs.readdirSync(COLLECTION_ART_DIR).filter(f => f.endsWith('.jpg')).length; } catch { /* none */ }
  res.json({
    version: APP_VERSION,
    uptimeSec: Math.floor(process.uptime()),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    songs: library.songs.length,
    scanning: library.scanning,
    lanJoin: LAN_JOIN_ENABLED,
    relay: state.relayHost?.status() ?? { enabled: relayConfig.enabled, status: 'idle' },
    collectionArt: { tracked: artTracked, files: artFiles, missing: missingArt },
    stage: {
      active: snap.active, phase: snap.phase, code: snap.code,
      mode: snap.mode, players: snap.players.length,
      tournament: snap.tournament ? {
        name: snap.tournament.name,
        status: snap.tournament.champion ? 'done' : snap.tournament.activeMatchId ? 'live' : 'pending',
      } : null,
    },
    capturedAt: new Date().toISOString(),
  });
});

app.get('/api/backup/parts', (_req, res) => {
  const parts = Object.entries(BACKUP_PARTS).map(([key, file]) => {
    let size = 0;
    try { size = fs.statSync(path.join(UQ_DATA_DIR, file)).size; } catch { /* absent */ }
    return { key, size };
  });
  let avatarCount = 0;
  try { avatarCount = fs.readdirSync(AVATARS_DIR).filter(f => !f.startsWith('.')).length; } catch { /* none */ }
  parts.push({ key: 'avatars', size: avatarCount });
  let artCount = 0;
  try { artCount = fs.readdirSync(COLLECTION_ART_DIR).filter(f => f.endsWith('.jpg')).length; } catch { /* none */ }
  parts.push({ key: 'collectionArt', size: artCount });
  res.json({ parts });
});

app.post('/api/backup/export', (req, res) => {
  const want = new Set<string>((req.body?.parts ?? []) as string[]);
  res.json(buildBackupBundle(want));
});

app.post('/api/backup/restore', requirePin, (req, res) => {
  if (req.body?.app !== 'ultraqueue') return res.status(400).json({ error: 'not an UltraQueue backup' });
  if (typeof req.body.format !== 'number' || req.body.format > 1) {
    return res.status(400).json({ error: `unsupported backup format ${req.body?.format ?? 'unknown'} — update the server first` });
  }
  const parts = (req.body.parts ?? {}) as Record<string, unknown>;
  const restored: string[] = [];
  for (const [key, file] of Object.entries(BACKUP_PARTS)) {
    if (parts[key] === undefined || parts[key] === null) continue;
    try {
      fs.writeFileSync(path.join(UQ_DATA_DIR, file), JSON.stringify(parts[key], null, 1));
      restored.push(key);
    } catch { /* skip bad part */ }
  }
  if (parts.avatars && typeof parts.avatars === 'object') {
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    for (const [name, b64] of Object.entries(parts.avatars as Record<string, string>)) {
      if (/[/\\]|\.\./.test(name) || typeof b64 !== 'string') continue;
      try { fs.writeFileSync(path.join(AVATARS_DIR, name), Buffer.from(b64, 'base64')); } catch { /* skip */ }
    }
    restored.push('avatars');
  }
  if (parts.collectionArt && typeof parts.collectionArt === 'object') {
    fs.mkdirSync(COLLECTION_ART_DIR, { recursive: true });
    for (const [name, b64] of Object.entries(parts.collectionArt as Record<string, string>)) {
      if (/[/\\]|\.\./.test(name) || !name.endsWith('.jpg') || typeof b64 !== 'string') continue;
      try { fs.writeFileSync(path.join(COLLECTION_ART_DIR, name), Buffer.from(b64, 'base64')); } catch { /* skip */ }
    }
    restored.push('collectionArt');
  }
  // in-memory state loads at boot — exit so the container restarts onto the restored files
  res.json({ ok: true, restored, restarting: true });
  setTimeout(() => process.exit(0), 400).unref();
});

app.post('/api/diag', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (typeof b.msg !== 'string' || typeof b.diag !== 'string') { res.status(400).json({ error: 'bad diag' }); return; }
  diagLog.push({
    at: Date.now(), ip: req.ip ?? '',
    v: String(b.v ?? '').slice(0, 20), diag: String(b.diag).slice(0, 40),
    kind: String(b.kind ?? '').slice(0, 40), msg: b.msg.slice(0, 500),
    stack: typeof b.stack === 'string' ? b.stack.slice(0, 4000) : undefined,
    url: String(b.url ?? '').slice(0, 200), ua: String(b.ua ?? '').slice(0, 160),
    player: b.player ? String(b.player).slice(0, 40) : undefined,
  });
  if (diagLog.length > 50) diagLog.splice(0, diagLog.length - 50);
  res.json({ ok: true });
});

app.get('/api/diag', (_req, res) => {
  res.json({ v: APP_VERSION, reports: diagLog.slice().reverse() });
});

app.get('/api/settings', (_req, res) => {
  res.json({
    usdbUser: storeConfig.user ?? null,
    usdbPassSet: !!storeConfig.pass || !!storeConfig.passProvider,
    usdbKeychain: !!storeConfig.keychain,
    llm: {
      enabled: llmConfig.enabled,
      baseUrl: llmConfig.baseUrl,
      model: llmConfig.model,
      keySet: !!llmConfig.key,
    },
    elevenLabs: {
      keySet: !!getElevenLabsApiKey(),
      voiceId: elevenLabsConfig.voiceId,
      voices: ELEVENLABS_VOICES,
    },
    integrations: { ...integrations },
    labs: { ...labs },
    queue: { fairness: party.fairness, maxPerSinger: state.queueMaxPerSinger, autopilot: state.queueAutopilot },
    backup: { auto: state.autoBackup },
    updates: { auto: state.autoUpdate },
    usdx: { autoContinue: state.usdxAutoContinue, autoplayDelay: state.usdxAutoplayDelay, deck: state.usdxDeck, joinCode: state.joinCodeRequired },
    host: { approval: host.approval, songApproval: host.songApproval, pinSet: !!host.pin },
    relay: state.relayHost?.status() ?? { ...relayConfig, status: 'idle', code: null, joinUrl: null, expiresAt: null, players: 0 },
    settingsPath,
  });
});

app.put('/api/settings', requirePin, async (req, res) => {
  const { usdbUser, usdbPass, llm, elevenLabs, integrations: integ, labs: labCfg, queue: queueCfg, host: hostCfg, backup: backupCfg, updates: updatesCfg, usdx: usdxCfg, relay: relayCfg } = (req.body ?? {}) as {
    usdbUser?: string; usdbPass?: string;
    llm?: { enabled?: boolean; baseUrl?: string; model?: string; key?: string };
    elevenLabs?: { key?: string; voiceId?: string };
    integrations?: { musicbrainz?: boolean; autoCover?: boolean; autoAudio?: boolean; autoVideo?: boolean; autoBackground?: boolean };
    labs?: Partial<typeof labs>;
    queue?: { fairness?: boolean; maxPerSinger?: number; autopilot?: boolean };
    host?: { approval?: boolean; songApproval?: boolean; pin?: string };
    backup?: { auto?: boolean };
    updates?: { auto?: boolean };
    usdx?: { autoContinue?: number; autoplayDelay?: number; deck?: boolean; joinCode?: boolean };
    relay?: { enabled?: boolean; url?: string; hostName?: string };
  };
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { /* fresh */ }
  if (usdbUser !== undefined) {
    storeConfig.user = usdbUser || undefined;
    saved.usdbUser = usdbUser;
  }
  if (usdbPass !== undefined) {
    storeConfig.pass = usdbPass || undefined;
    storeConfig.passProvider = undefined;
    storeConfig.keychain = false;
    if (usdbPass && storeConfig.user && await keychainSet(storeConfig.user, usdbPass)) {
      // Password lives in the OS keychain — keep only the marker on disk.
      storeConfig.keychain = true;
      storeConfig.pass = undefined;
      storeConfig.passProvider = () => keychainGet(storeConfig.user ?? '').then(v => v ?? undefined);
      saved.usdbPass = '';
      saved.usdbKeychain = true;
    } else {
      if (storeConfig.user) void keychainDelete(storeConfig.user);
      saved.usdbPass = usdbPass;
      saved.usdbKeychain = false;
    }
  }
  if (llm && typeof llm === 'object') {
    if (llm.enabled !== undefined) llmConfig.enabled = !!llm.enabled;
    if (llm.baseUrl !== undefined) llmConfig.baseUrl = llm.baseUrl.replace(/\/+$/, '');
    if (llm.model !== undefined) llmConfig.model = llm.model.trim();
    if (llm.key !== undefined) llmConfig.key = llm.key;
    saved.llm = { ...llmConfig };
  }
  if (elevenLabs && typeof elevenLabs === 'object') {
    if (elevenLabs.key !== undefined) elevenLabsConfig.key = elevenLabs.key.trim();
    if (elevenLabs.voiceId !== undefined && elevenLabs.voiceId.trim()) {
      elevenLabsConfig.voiceId = elevenLabs.voiceId.trim();
    }
    saved.elevenLabs = { ...elevenLabsConfig };
  }
  if (integ && typeof integ === 'object') {
    if (integ.musicbrainz !== undefined) integrations.musicbrainz = !!integ.musicbrainz;
    if (integ.autoCover !== undefined) integrations.autoCover = !!integ.autoCover;
    for (const k of ['autoAudio', 'autoVideo', 'autoBackground'] as const) {
      if (integ[k] !== undefined) integrations[k] = !!integ[k];
  // hands-off party mode: labs.autoplay drives the auto-advance flag
  if (labCfg && typeof labCfg === 'object' && (labCfg as Record<string, unknown>).autoplay !== undefined) {
    state.autoQueue = !!(labCfg as Record<string, unknown>).autoplay;
    saveAutoQueue();
  }
    }
    saved.integrations = { ...integrations };
  }
  if (labCfg && typeof labCfg === 'object') {
    for (const k of Object.keys(labs) as (keyof typeof labs)[]) {
      if (typeof labCfg[k] === 'boolean') labs[k] = labCfg[k]!;
    }
    saved.labs = { ...labs };
  }
  if (queueCfg && typeof queueCfg === 'object') {
    if (queueCfg.fairness !== undefined) party.setFairness(!!queueCfg.fairness);
    if (queueCfg.maxPerSinger !== undefined)
      state.queueMaxPerSinger = Math.max(0, Math.min(20, Math.round(Number(queueCfg.maxPerSinger) || 0)));
    if (queueCfg.autopilot !== undefined) state.queueAutopilot = !!queueCfg.autopilot;
    saved.queue = { fairness: party.fairness, maxPerSinger: state.queueMaxPerSinger, autopilot: state.queueAutopilot };
  }
  if (backupCfg && typeof backupCfg === 'object') {
    if (backupCfg.auto !== undefined) state.autoBackup = !!backupCfg.auto;
    saved.backup = { auto: state.autoBackup };
    runAutoBackup(); // write today's dump immediately when toggled on
  }
  if (updatesCfg && typeof updatesCfg === 'object') {
    if (updatesCfg.auto !== undefined) state.autoUpdate = !!updatesCfg.auto;
    saved.updates = { auto: state.autoUpdate };
  }
  if (usdxCfg && typeof usdxCfg === 'object') {
    if (usdxCfg.autoContinue !== undefined)
      state.usdxAutoContinue = Math.max(0, Math.min(300, Math.round(Number(usdxCfg.autoContinue) || 0)));
    if (usdxCfg.autoplayDelay !== undefined)
      state.usdxAutoplayDelay = Math.max(0, Math.min(60, Math.round(Number(usdxCfg.autoplayDelay) || 0)));
    if (usdxCfg.deck !== undefined) state.usdxDeck = !!usdxCfg.deck;
    if (usdxCfg.joinCode !== undefined) { state.joinCodeRequired = !!usdxCfg.joinCode; writeJoinFile(); broadcastParty(); }
    saved.usdx = { autoContinue: state.usdxAutoContinue, autoplayDelay: state.usdxAutoplayDelay, deck: state.usdxDeck, joinCode: state.joinCodeRequired };
  }
  if (hostCfg && typeof hostCfg === 'object') {
    if (hostCfg.approval !== undefined) host.approval = !!hostCfg.approval;
    if (hostCfg.songApproval !== undefined) host.songApproval = !!hostCfg.songApproval;
    if (hostCfg.pin !== undefined) host.pin = hostCfg.pin.slice(0, 64);
    saved.host = { approval: host.approval, songApproval: host.songApproval, pin: host.pin };
  }
  if (relayCfg && typeof relayCfg === 'object') {
    if (relayCfg.enabled !== undefined) relayConfig.enabled = !!relayCfg.enabled;
    if (typeof relayCfg.url === 'string' && relayCfg.url.trim()) relayConfig.url = relayCfg.url.trim().replace(/\/+$/, '');
    if (typeof relayCfg.hostName === 'string') relayConfig.hostName = relayCfg.hostName.slice(0, 40);
    saved.relay = { ...relayConfig };
    // apply live + push the fresh status — without this the toggle only
    // updated when a status transition happened to emit relay:status,
    // so flipping it back on looked dead while the stage was closed
    void state.relayHost?.configure({ ...relayConfig })
      .then(st => io.emit('relay:status', st))
      .catch(() => { /* status push is best-effort */ });
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(saved, null, 2), 'utf8');
  usdb.reset(); // force re-login with new creds on next store call
  res.json({ ok: true });
});

app.post('/api/labs/llm-test', async (_req, res) => {
  if (!llmConfig.enabled) return res.status(400).json({ error: 'LLM integration is disabled' });
  if (!llmConfig.baseUrl) return res.status(400).json({ error: 'no base URL configured' });
  try {
    const r = await fetch(`${llmConfig.baseUrl}/models`, {
      headers: llmConfig.key ? { authorization: `Bearer ${llmConfig.key}` } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return res.status(502).json({ error: `${llmConfig.baseUrl} answered HTTP ${r.status}` });
    const d = await r.json() as { data?: { id: string }[] };
    const models = (d.data ?? []).map(m => m.id);
    res.json({
      ok: true,
      models: models.slice(0, 20),
      modelFound: !llmConfig.model || models.length === 0 || models.includes(llmConfig.model),
    });
  } catch (e) {
    res.status(502).json({ error: `cannot reach ${llmConfig.baseUrl}: ${(e as Error).message}` });
  }
});

app.post('/api/labs/suggest', async (req, res) => {
  if (!llmLabOn('suggester')) {
    return res.status(403).json({ error: 'Song suggester is off or the LLM is not connected (Settings → Labs)' });
  }
  const prompt = String(req.body?.prompt ?? '').slice(0, 500).trim();
  if (!prompt) return res.status(400).json({ error: 'prompt required' });
  const MAX = 600;
  const all = library.songs;
  // cheap keyword pre-filter: keep the prompt small for CPU-bound local
  // models — a full-catalog prompt can take minutes just to tokenise
  const words = prompt.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 2);
  const decade = /(\d{2})s\b|\b(19|20)(\d0)s\b/.exec(prompt.toLowerCase());
  const decadeYear = decade ? (decade[2] ? parseInt(decade[2] + decade[3]) : 1900 + parseInt(decade[1])) : null;
  let pool = all;
  if (decadeYear) {
    const lo = decadeYear, hi = decadeYear + 9;
    pool = pool.filter(s => { const y = parseInt(s.year); return y >= lo && y <= hi; });
  }
  const genreHits = pool.filter(s => words.some(w => s.genre.toLowerCase().includes(w)
    || s.artist.toLowerCase().includes(w) || s.title.toLowerCase().includes(w)
    || s.language.toLowerCase().includes(w) || s.languages.some(l => l.toLowerCase().includes(w))));
  if (genreHits.length >= 20) pool = genreHits;
  if (pool.length > MAX) pool = pool.filter((_, i) => i % Math.ceil(pool.length / MAX) === 0);
  const catalog = pool.slice(0, MAX)
    .map(s => `${s.id}\t${s.artist} - ${s.title}\t${s.genre || '-'}\t${s.year || '-'}\t${s.language || s.languages.join('/') || '-'}`);
  try {
    const content = await llmChat([
      {
        role: 'system',
        content: 'You are a karaoke DJ. Pick up to 10 songs from the catalog that best fit the request. '
          + 'Reply with ONLY JSON: {"picks":[{"id":"<song id>","reason":"<one short sentence>"}]}. '
          + 'Use only ids that appear in the catalog.',
      },
      {
        role: 'user',
        content: `Request: ${prompt}\n\nCatalog (id<TAB>artist - title<TAB>genre<TAB>year<TAB>language):\n${catalog.join('\n')}`,
      },
    ], 1500);
    const parsed = llmJson<{ picks?: { id?: string; reason?: string }[] }>(content);
    const picks = (parsed?.picks ?? [])
      .map(p => ({ song: p.id ? publicSong(library.song(String(p.id))) : null, reason: String(p.reason ?? '') }))
      .filter(p => p.song !== null)
      .slice(0, 10);
    res.json({ picks });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/labs/cleanup', (_req, res) => {
  if (!llmLabOn('cleanup')) {
    return res.status(403).json({ error: 'Cleanup tool is off or the LLM is not connected (Settings → Labs)' });
  }
  const issues = library.songs.map(s => {
    const problems: string[] = [];
    if (!s.artist.trim()) problems.push('no artist');
    if (!s.title.trim()) problems.push('no title');
    if (!s.genre.trim()) problems.push('no genre');
    if (!s.year.trim()) problems.push('no year');
    if (!s.hasCover) problems.push('no cover');
    if (s.variantIds && s.variantIds.length) problems.push(`${s.variantIds.length} other cop${s.variantIds.length === 1 ? 'y' : 'ies'}`);
    if (s.title && s.title === s.title.toUpperCase() && /[A-Z]/.test(s.title)) problems.push('ALL-CAPS title');
    if (s.artist && s.artist === s.artist.toUpperCase() && /[A-Z]/.test(s.artist)) problems.push('ALL-CAPS artist');
    return problems.length ? { songId: s.id, artist: s.artist, title: s.title, problems } : null;
  }).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 300);
  res.json({ issues, scanned: library.songs.length });
});

app.post('/api/labs/roulette', (req, res) => {
  if (!labOn('roulette')) return res.status(403).json({ error: 'Karaoke roulette is off (Settings → Labs)' });
  const name = String(req.body?.name ?? 'Guest').slice(0, 40) || 'Guest';
  const duet = req.body?.duet === true;
  const exclude = new Set<string>(Array.isArray(req.body?.exclude) ? req.body.exclude.map(String) : []);
  const pick = roulettePick(name, exclude, duet);
  if (!pick) return res.status(404).json({ error: duet ? 'No eligible duets left' : 'No eligible songs left — everything is queued, excluded, or was sung tonight' });
  let partner: string | null = null;
  if (duet) {
    // suggest a partner: genre match with the pick + duet history with the spinner
    const pg = pick.genre?.toLowerCase() ?? '';
    const weights = players.list().filter(p => !p.pending && p.name !== name).map(p => {
      let w = 1;
      const pNames = players.namesFor(p.name);
      const nameSet2 = players.namesFor(name);
      for (const e of state.uqHistory) {
        const eS = e.singer?.toLowerCase(), eP = e.partner?.toLowerCase();
        const credits = pNames.has(eS ?? '') || pNames.has(eP ?? '');
        if (!credits) continue;
        const s = library.songs.find(x => x.id === e.songId);
        if (s?.genre?.toLowerCase() === pg && pg) w += 2;
        if (s?.duet) w += 0.5;
        if ((nameSet2.has(eS ?? '') && pNames.has(eP ?? '')) || (pNames.has(eS ?? '') && nameSet2.has(eP ?? ''))) w += 3;
      }
      return { name: p.name, w };
    });
    if (weights.length) {
      let roll = Math.random() * weights.reduce((a, b) => a + b.w, 0);
      partner = weights[weights.length - 1].name;
      for (const c of weights) { roll -= c.w; if (roll <= 0) { partner = c.name; break; } }
    }
  }
  res.json({ song: pickSummary(pick), partner });
});

app.post('/api/labs/roulette/queue', (req, res) => {
  if (!labOn('roulette')) return res.status(403).json({ error: 'Karaoke roulette is off (Settings → Labs)' });
  const name = String(req.body?.name ?? 'Guest').slice(0, 40) || 'Guest';
  const partner = typeof req.body?.partner === 'string' ? req.body.partner.slice(0, 40) : undefined;
  const song = library.song(String(req.body?.songId ?? ''));
  if (!song) return res.status(404).json({ error: 'pick expired — spin again' });
  if (state.queueMaxPerSinger > 0) {
    const queuedBy = party.state.queue.filter(q => q.addedBy === name || q.duetPartner === name).length
      + party.state.pendingRequests.filter(r => r.addedBy === name || r.duetPartner === name).length;
    if (queuedBy >= state.queueMaxPerSinger) {
      return res.status(429).json({ error: `${name} already has ${state.queueMaxPerSinger} queued` });
    }
  }
  // jumbotron slot-reel reveal — the TV spins and lands on the pick
  io.emit('roulette', { by: name, partner: partner ?? null, song: pickSummary(song), pending: !!host.songApproval });
  if (host.songApproval) {
    party.requestAdd(song, name, partner);
    return res.json({ ok: true, pending: true, song: pickSummary(song) });
  }
  party.queueAdd(song, name, partner);
  res.json({ ok: true, song: pickSummary(song) });
});

app.post('/api/labs/cleanup/suggest', async (req, res) => {
  if (!llmLabOn('cleanup')) {
    return res.status(403).json({ error: 'Cleanup tool is off or the LLM is not connected (Settings → Labs)' });
  }
  const ids: string[] = Array.isArray(req.body?.songIds) ? req.body.songIds.slice(0, 12).map(String) : [];
  const songs = ids.map(id => library.song(id)).filter((s): s is NonNullable<typeof s> => !!s);
  if (!songs.length) return res.status(400).json({ error: 'valid songIds required' });
  const rows = songs.map(s =>
    `${s.id}\tartist="${s.artist}"\ttitle="${s.title}"\tgenre="${s.genre}"\tyear="${s.year}"\tlanguage="${s.language}"\tfile="${s.file}"`);
  try {
    const content = await llmChat([
      {
        role: 'system',
        content: 'You clean up karaoke library metadata. For each song, propose corrected '
          + 'artist, title, genre, year and language. Fix casing (no ALL-CAPS), obvious typos, '
          + 'and fill blanks from the artist/title/file name when confident — otherwise repeat '
          + 'the existing value. Reply with ONLY JSON: '
          + '{"fixes":[{"id":"<song id>","artist":"","title":"","genre":"","year":"","language":""}]}.',
      },
      { role: 'user', content: rows.join('\n') },
    ], 2000);
    const parsed = llmJson<{ fixes?: Record<string, unknown>[] }>(content);
    const fixes = (parsed?.fixes ?? [])
      .filter(f => typeof f.id === 'string' && library.song(f.id))
      .map(f => ({
        id: String(f.id),
        fields: Object.fromEntries(
          ['artist', 'title', 'genre', 'year', 'language']
            .map(k => [k, typeof f[k] === 'string' ? String(f[k]).trim() : ''])
            .filter(([, v]) => v),
        ),
      }));
    res.json({ fixes });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.get('/api/push/key', (_req, res) => res.json({ key: state.vapidKeys!.publicKey }));

app.post('/api/push/subscribe', (req, res) => {
  const { subscription, name } = req.body ?? {};
  const ep = subscription?.endpoint;
  const keys = subscription?.keys;
  if (!ep || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'subscription required' });
  pushSubs.set(ep, { endpoint: ep, keys, name: String(name ?? 'Guest').slice(0, 40) });
  savePushSubs();
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const ep = req.body?.endpoint;
  if (ep && pushSubs.delete(String(ep))) savePushSubs();
  res.json({ ok: true });
});

app.get('/api/labs/recap', (_req, res) => {
  if (!labOn('recap')) {
    return res.status(403).json({ error: 'Session recap is off (Settings → Labs)' });
  }
  const since = Date.now() - 16 * 3600 * 1000;
  const events = usdxScores.all().filter(e => e.date >= since);
  const bySinger = new Map<string, { name: string; songs: number; best: number; total: number; bestTitle: string; bestArtist: string }>();
  const genres = new Map<string, number>();
  let best: { player: string; score: number; artist: string; title: string } | null = null;
  for (const e of events) {
    const p = bySinger.get(e.player) ?? { name: e.player, songs: 0, best: 0, total: 0, bestTitle: '', bestArtist: '' };
    p.songs++; p.total += e.score;
    if (e.score > p.best) { p.best = e.score; p.bestTitle = e.title; p.bestArtist = e.artist; }
    bySinger.set(e.player, p);
    if (!best || e.score > best.score) best = { player: e.player, score: e.score, artist: e.artist, title: e.title };
    const song = library.byArtistTitle.get(`${e.artist} : ${e.title}`);
    if (song?.genre) genres.set(song.genre, (genres.get(song.genre) ?? 0) + 1);
  }
  const singers = [...bySinger.values()]
    .map(p => ({ ...p, avg: p.songs ? Math.round(p.total / p.songs) : 0 }))
    .sort((a, b) => b.songs - a.songs || b.best - a.best);
  const mvp = singers
    .filter(s => s.songs >= 2)
    .sort((a, b) => b.avg - a.avg)[0] ?? singers[0] ?? null;
  res.json({
    windowHours: 16,
    songs: events.length,
    singers,
    mostSung: singers[0] ?? null,
    bestScore: best,
    genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([genre, count]) => ({ genre, count })),
    mvp,
    firstAt: events.length ? Math.min(...events.map(e => e.date)) : null,
    lastAt: events.length ? Math.max(...events.map(e => e.date)) : null,
    reactions: (() => {
      const rs = state.reactionLog.filter(r => r.at >= since);
      const byEmoji = new Map<string, number>();
      const bySong = new Map<string, { title: string; artist: string; count: number }>();
      for (const r of rs) {
        byEmoji.set(r.emoji, (byEmoji.get(r.emoji) ?? 0) + 1);
        if (!r.title) continue;
        const key = r.songId ?? `${r.artist}:${r.title}`;
        const s = bySong.get(key) ?? { title: r.title, artist: r.artist, count: 0 };
        s.count++;
        bySong.set(key, s);
      }
      const topEmoji = [...byEmoji.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const hyped = [...bySong.values()].sort((a, b) => b.count - a.count)[0] ?? null;
      return { total: rs.length, topEmoji, hyped };
    })(),
  });
});

}
