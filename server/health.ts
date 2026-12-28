/**
 * Song health — flags chart/file problems before they ruin a party:
 *
 *  - `no-audio`        chart exists but its audio file is missing
 *  - `audio-short`     audio file is much shorter than the chart expects
 *                      (wrong/truncated file, or notes running past the end)
 *  - `no-lyrics`       chart has no notes at all
 *  - `video-missing`   #VIDEO names a file that isn't in the folder
 *  - `unverified`      lyric timing has never been reviewed in the editor
 *  - `ends-early`      chart stops way before the audio ends — the classic
 *                      "lyrics run too fast" signature (or truncated lyrics)
 *  - `bpm-bad`         parsed BPM outside the sane 40–320 window
 *  - `bpm-normalize`   parsed BPM outside 70–180 — Tools → Normalize BPM fixes
 *  - `overlaps`        notes overlap within a vocal part (auto-fix trims these)
 *  - `low-conf`        pitch-detector confidence below the review threshold
 *
 * Cheap checks (no I/O) are computed live from the Song record. Audio
 * durations need ffprobe, so they're measured in a background queue after
 * each library scan and cached in `.ultraqueue-health.json` (keyed by file
 * size+mtime, so rescans don't reprobe). Chart end-times are parsed lazily
 * in the same pass and cached the same way.
 *
 * Orphan folders — directories with media files but no .txt/.ult chart —
 * are reported separately so the user knows a song never made it into the
 * library at all.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { cachedLoudness, measureLoudness, storeLoudness } from './loudness.js';
import {
  cachedFingerprint, fingerprintAvailable, fingerprintFile,
  findDupeGroups, pruneFingerprints, storeFingerprint,
} from './fingerprint.js';
import { timedLyrics } from './ult.js';
import { stemSet } from './stems.js';
import { decodeUlt } from './encoding.js';
import { parseUltToStructured } from './importer.js';
import { countExplicit } from '../web/src/chartUtils.js';
import type { Song } from './types.js';
import type { Library } from './library.js';

export type SongIssueId =
  | 'no-audio' | 'audio-short' | 'no-lyrics' | 'video-missing' | 'unverified'
  | 'ends-early' | 'bpm-bad' | 'bpm-normalize' | 'overlaps' | 'low-conf'
  | 'explicit-words' | 'duplicate' | 'no-stems';

export interface SongHealthDetail {
  issues: SongIssueId[];
  /** probed audio length (null until probed / probe failed) */
  audioMs: number | null;
  /** what the chart expects the song to run to (LENGTH, END or last note + outro margin) */
  expectedMs: number | null;
  timingReviewed: boolean;
  /** deep chart metrics — present once the background pass has analyzed the file */
  chart?: ChartMetrics | null;
  /** song ids whose audio fingerprint matches this song's (chromaprint dupes) */
  dupeOf?: string[];
}

/** Timing/pitch metrics parsed from the chart text — used for the "will this song play right?" flags. */
export interface ChartMetrics {
  /** real (disambiguated) BPM, null when the file has no #BPM */
  bpm: number | null;
  /** first lyric time in ms (GAP + first note) */
  firstMs: number;
  /** last note end in ms */
  endMs: number;
  noteCount: number;
  phraseCount: number;
  /** overlapping note pairs within a vocal part */
  overlaps: number;
  /** notes below the 0.65 pitch-confidence review threshold */
  lowConf: number;
  /** explicit words found in lyric text — maskable via chart-fix 'censor' */
  explicit: number;
}

interface ProbeRec { ms: number; size: number; mtime: number }
interface ChartEndRec { ms: number; mtime: number }
interface ChartRec extends ChartMetrics { mtime: number }
interface ReviewRec { at: number; mtime: number }
interface HealthCache {
  probes: Record<string, ProbeRec>;
  chartEnds: Record<string, ChartEndRec>;
  charts: Record<string, ChartRec>;
  reviewed: Record<string, ReviewRec>;
}

const MEDIA_EXTS = new Set(['.mp3', '.ogg', '.oga', '.wav', '.flac', '.m4a', '.aac', '.opus', '.wma', '.mp4', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.flv', '.ts']);
const CHART_EXTS = new Set(['.txt', '.ult']);
const AUDIO_EXTS = new Set(['.mp3', '.ogg', '.oga', '.wav', '.flac', '.m4a', '.aac', '.opus', '.wma']);
const SHORT_TOLERANCE_MS = 10_000;
const OUTRO_MARGIN_MS = 8_000;
const MIN_SONG_MS = 30_000;

export interface OrphanDir { dir: string; files: string[] }

export class SongHealth {
  private songsDir: string;
  private dataDir: string;
  private file: string;
  private cache: HealthCache = { probes: {}, chartEnds: {}, charts: {}, reviewed: {} };
  private saveTimer: NodeJS.Timeout | null = null;
  private probeQueue: Song[] = [];
  private probeRunning = false;
  probing = { done: 0, total: 0 };
  orphans: OrphanDir[] = [];
  private dupeMap = new Map<string, string[]>();
  private dupeGroups: string[][] | null = null;
  private dupesDirty = true;

  constructor(songsDir: string, dataDir: string) {
    this.songsDir = songsDir;
    this.dataDir = dataDir;
    this.file = path.join(dataDir, '.ultraqueue-health.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<HealthCache>;
      this.cache = {
        probes: raw.probes ?? {},
        chartEnds: raw.chartEnds ?? {},
        charts: raw.charts ?? {},
        reviewed: raw.reviewed ?? {},
      };
    } catch { /* first run */ }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try { fs.writeFileSync(this.file, JSON.stringify(this.cache)); } catch { /* non-fatal */ }
    }, 1500);
  }

  private songUltPath(song: Song): string {
    return path.join(this.songsDir, song.id);
  }

  private audioPath(song: Song): string | null {
    if (!song.audio) return null;
    return path.join(path.dirname(this.songUltPath(song)), song.audio);
  }

  /** Per-song health — cheap issues are live, probed data comes from the cache. */
  detail(song: Song): SongHealthDetail {
    const issues: SongIssueId[] = [];
    if (!song.hasAudio) issues.push('no-audio');
    if (this.dupeMap.has(song.id)) issues.push('duplicate');
    if ((song.noteCount ?? 0) === 0) issues.push('no-lyrics');
    if (song.videoRef && !song.hasVideo) issues.push('video-missing');
    if (!this.timingReviewed(song)) issues.push('unverified');

    let audioMs: number | null = null;
    const ap = this.audioPath(song);
    if (ap) {
      try {
        const st = fs.statSync(ap);
        const rec = this.cache.probes[song.id];
        if (rec && rec.size === st.size && rec.mtime === st.mtimeMs) audioMs = rec.ms;
      } catch { /* file vanished */ }
    }

    let chartEnd: number | null = null;
    try {
      const st = fs.statSync(this.songUltPath(song));
      const ce = this.cache.chartEnds[song.id];
      if (ce && ce.mtime === st.mtimeMs) chartEnd = ce.ms;
    } catch { /* ignore */ }

    const expectedMs = song.lengthMs ?? song.endMs ?? (chartEnd != null ? chartEnd + OUTRO_MARGIN_MS : null);
    if (audioMs != null && expectedMs != null && expectedMs > MIN_SONG_MS && expectedMs - audioMs > SHORT_TOLERANCE_MS) {
      issues.push('audio-short');
    }

    // Deep chart metrics — read-only from cache; populated by the probe pass.
    const ch = this.chartOf(song);
    if (ch) {
      if (ch.bpm == null || ch.bpm < 40 || ch.bpm > 320) issues.push('bpm-bad');
      else if (ch.bpm < 70 || ch.bpm > 180) issues.push('bpm-normalize');
      if (ch.overlaps > 0) issues.push('overlaps');
      if (ch.lowConf > 0) issues.push('low-conf');
      if (ch.explicit > 0) issues.push('explicit-words');
      // "Lyrics too fast" signature: chart ends far short of the real audio.
      // Mirrors the auto-gap endpoint's 0.56 cutoff; needs the audio probe.
      if (audioMs != null && audioMs >= 45_000 && ch.endMs > 0 && ch.endMs < audioMs * 0.55) {
        issues.push('ends-early');
      }
    }
    // ML stems unlock the vocal lane, pitch-fit on the real vocal and stem
    // layers in Stage — flag until demucs has produced them.
    if (ap && !stemSet(this.dataDir, song.id, ap)) issues.push('no-stems');
    return {
      issues, audioMs, expectedMs, timingReviewed: this.timingReviewed(song), chart: ch,
      dupeOf: this.dupeMap.get(song.id),
    };
  }

  /** Cached deep-chart analysis — null until the background pass has run. */
  private chartOf(song: Song): ChartMetrics | null {
    const rec = this.cache.charts[song.id];
    if (!rec) return null;
    try {
      if (rec.mtime !== fs.statSync(this.songUltPath(song)).mtimeMs) return null;
    } catch { return null; }
    const { bpm, firstMs, endMs, noteCount, phraseCount, overlaps, lowConf } = rec;
    return { bpm, firstMs, endMs, noteCount, phraseCount, overlaps, lowConf, explicit: rec.explicit ?? 0 };
  }

  /** Just the flag list — cheap, for embedding in the library payload. */
  issues(song: Song): SongIssueId[] {
    return this.detail(song).issues;
  }

  /** True when a pickable song is healthy enough to hand to a random selector. */
  pickable(song: Song): boolean {
    if (!song.hasAudio) return false;
    const d = this.detail(song);
    return !d.issues.includes('audio-short') && !d.issues.includes('no-lyrics')
      && !d.issues.includes('ends-early') && !d.issues.includes('bpm-bad');
  }

  timingReviewed(song: Song): boolean {
    const rec = this.cache.reviewed[song.id];
    if (!rec) return false;
    try { return rec.mtime === fs.statSync(this.songUltPath(song)).mtimeMs; } catch { return false; }
  }

  markReviewed(songId: string, reviewed = true): void {
    const ult = path.join(this.songsDir, songId);
    try {
      const mtime = fs.statSync(ult).mtimeMs;
      if (reviewed) this.cache.reviewed[songId] = { at: Date.now(), mtime };
      else delete this.cache.reviewed[songId];
      this.scheduleSave();
    } catch { /* ignore */ }
  }

  /** Call after every library scan: refresh orphans and queue unprobed files. */
  onScan(lib: Library): void {
    this.scanOrphans(lib);
    const seen = new Set(lib.songs.map(s => s.id));
    // Drop cache rows for songs that no longer exist
    for (const k of Object.keys(this.cache.probes)) if (!seen.has(k)) delete this.cache.probes[k];
    for (const k of Object.keys(this.cache.chartEnds)) if (!seen.has(k)) delete this.cache.chartEnds[k];
    for (const k of Object.keys(this.cache.charts)) if (!seen.has(k)) delete this.cache.charts[k];
    for (const k of Object.keys(this.cache.reviewed)) if (!seen.has(k)) delete this.cache.reviewed[k];
    pruneFingerprints(seen);
    this.dupesDirty = true;
    this.recomputeDupes(lib);

    this.probeQueue = lib.songs.filter(s => {
      if (this.needsProbe(s)) return true;
      if (this.needsChartEnd(s)) return true;
      if (this.needsChart(s)) return true;
      if (this.needsLoudness(s)) return true;
      if (this.needsFingerprint(s)) return true;
      return false;
    });
    this.probing = { done: 0, total: this.probeQueue.length };
    if (this.probeQueue.length) void this.runProbes();
  }

  private needsProbe(s: Song): boolean {
    const ap = this.audioPath(s);
    if (!ap) return false;
    try {
      const st = fs.statSync(ap);
      const rec = this.cache.probes[s.id];
      return !rec || rec.size !== st.size || rec.mtime !== st.mtimeMs;
    } catch { return false; }
  }

  /** Loudness measured once per audio file; re-measured when the file's mtime
      is newer than the cached reading (re-import / replaced audio). */
  private needsLoudness(s: Song): boolean {
    const ap = this.audioPath(s);
    if (!ap) return false;
    return !cachedLoudness(s.id, ap);
  }

  /** Fingerprinted once per audio file for dupe detection (needs fpcalc). */
  private needsFingerprint(s: Song): boolean {
    const ap = this.audioPath(s);
    if (!ap) return false;
    return !cachedFingerprint(s.id, ap);
  }

  private needsChartEnd(s: Song): boolean {
    if ((s.noteCount ?? 0) === 0 || s.lengthMs != null || s.endMs != null) return false;
    try {
      const st = fs.statSync(this.songUltPath(s));
      const ce = this.cache.chartEnds[s.id];
      return !ce || ce.mtime !== st.mtimeMs;
    } catch { return false; }
  }

  /** Deep chart analysis needed when the .txt changed since the cached rec. */
  private needsChart(s: Song): boolean {
    if ((s.noteCount ?? 0) === 0) return false;
    try {
      const st = fs.statSync(this.songUltPath(s));
      const rec = this.cache.charts[s.id];
      return !rec || rec.mtime !== st.mtimeMs;
    } catch { return false; }
  }

  /** Parse the chart and extract timing/overlap/confidence metrics. */
  private analyzeChart(s: Song, durationS: number | undefined): ChartRec | null {
    const ult = this.songUltPath(s);
    try {
      const st = fs.statSync(ult);
      const parsed = parseUltToStructured(decodeUlt(fs.readFileSync(ult)), { durationS });
      const bpm = parsed.bpm > 0 ? parsed.bpm : null;
      const spb = 60 / ((bpm ?? 120) * 16);
      const gap = parsed.gapMs ?? 0;

      let firstMs = Infinity, endMs = 0, noteCount = 0, lowConf = 0, overlaps = 0;
      // Overlaps: within a phrase, plus across the boundary between consecutive
      // phrases of the same vocal part (duet parts overlap legitimately).
      const lastEndByPart = new Map<string, number>();
      for (const ph of parsed.phrases) {
        const sorted = [...ph.notes].sort((a, b) => a.start - b.start);
        let prevEnd: number | null = lastEndByPart.get(String(ph.part)) ?? null;
        for (const n of sorted) {
          noteCount++;
          if (n.confidence != null && n.confidence < 0.65) lowConf++;
          if (prevEnd != null && n.start < prevEnd - 1e-6) overlaps++;
          prevEnd = Math.max(prevEnd ?? -Infinity, n.start + n.duration);
          firstMs = Math.min(firstMs, n.start);
          endMs = Math.max(endMs, n.start + n.duration);
        }
        lastEndByPart.set(String(ph.part), prevEnd ?? 0);
      }
      if (!noteCount) return null;
      return {
        mtime: st.mtimeMs,
        bpm,
        firstMs: Math.round(gap + firstMs * spb * 1000),
        endMs: Math.round(gap + endMs * spb * 1000),
        noteCount,
        phraseCount: parsed.phrases.length,
        overlaps,
        lowConf,
        explicit: countExplicit(parsed.phrases),
      };
    } catch { return null; }
  }

  private async runProbes(): Promise<void> {
    if (this.probeRunning) return;
    this.probeRunning = true;
    const fpOk = await fingerprintAvailable();
    try {
      const workers = Array.from({ length: 3 }, async () => {
        for (;;) {
          const s = this.probeQueue.shift();
          if (!s) return;
          try {
            const ap = this.audioPath(s);
            if (ap) {
              const st = fs.statSync(ap);
              const ms = await probeMs(ap);
              if (ms != null) this.cache.probes[s.id] = { ms, size: st.size, mtime: st.mtimeMs };
              if (this.needsLoudness(s)) {
                const l = await measureLoudness(ap);
                if (l) storeLoudness(s.id, l, ap);
              }
              if (fpOk && this.needsFingerprint(s)) {
                const fp = await fingerprintFile(ap);
                if (fp) { storeFingerprint(s.id, fp, ap); this.dupesDirty = true; }
              }
            }
            if (this.needsChartEnd(s)) {
              const st = fs.statSync(this.songUltPath(s));
              const tl = timedLyrics(this.songUltPath(s));
              const end = tl.lines.reduce((m, l) => Math.max(m, l.endT ?? 0), 0);
              if (end > 0) this.cache.chartEnds[s.id] = { ms: Math.round(end * 1000), mtime: st.mtimeMs };
            }
            if (this.needsChart(s)) {
              // Probe lands just above when audio exists → the parser's
              // raw-vs-real #BPM disambiguation gets real duration evidence.
              const rec = this.analyzeChart(s, this.cache.probes[s.id]?.ms ? this.cache.probes[s.id].ms / 1000 : undefined);
              if (rec) this.cache.charts[s.id] = rec;
            }
          } catch { /* probe failure is fine — song just stays unflagged */ }
          this.probing.done++;
          this.scheduleSave();
        }
      });
      await Promise.all(workers);
    } finally {
      this.probeRunning = false;
      this.dupesDirty = true;
      this.scheduleSave();
    }
  }

  /** Pairwise fingerprint pass — groups songs sharing the same audio. */
  private recomputeDupes(lib: Library): void {
    const fps = new Map<string, number[]>();
    for (const s of lib.songs) {
      const ap = this.audioPath(s);
      if (!ap) continue;
      const f = cachedFingerprint(s.id, ap);
      if (f) fps.set(s.id, f.fp);
    }
    this.dupeGroups = findDupeGroups(fps);
    this.dupeMap = new Map();
    for (const g of this.dupeGroups) {
      for (const id of g) this.dupeMap.set(id, g.filter(x => x !== id));
    }
    this.dupesDirty = false;
  }

  /** Find folders holding media files but no chart — songs that never got scanned. */
  private scanOrphans(lib: Library): void {
    const out: OrphanDir[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || out.length >= 200) return;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      const files = entries.filter(e => e.isFile()).map(e => e.name);
      const hasChart = files.some(f => CHART_EXTS.has(path.extname(f).toLowerCase()));
      const media = files.filter(f => MEDIA_EXTS.has(path.extname(f).toLowerCase()));
      if (!hasChart && media.length) {
        out.push({ dir: path.relative(this.songsDir, dir) || path.basename(dir), files: media.slice(0, 4) });
      }
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
      }
    };
    try { walk(this.songsDir, 1); } catch { /* no songs dir */ }
    // A folder whose only problem is a chart sitting beside it isn't an orphan —
    // those are already songs; true orphans have media but nothing for USDX to load.
    this.orphans = out.filter(o => !lib.songs.some(s => s.path === `/${o.dir}` || s.path === o.dir));
  }

  /** `all` returns every song (catalog mode); default keeps it to flagged rows. */
  summary(lib: Library, all = false) {
    if (this.dupesDirty) this.recomputeDupes(lib);
    const rows = lib.songs.map(s => ({ s, d: this.detail(s) }));
    const flagged = rows.filter(x => x.d.issues.length);
    const counts = {} as Record<SongIssueId, number>;
    for (const x of flagged) for (const i of x.d.issues) counts[i] = (counts[i] ?? 0) + 1;
    const list = all ? rows : flagged;
    const hidden = rows.filter(x =>
      (!x.s.hasAudio && !x.s.hasVideo) || x.d.issues.includes('no-lyrics')).length;
    return {
      probing: this.probing,
      counts,
      total: lib.songs.length,
      hiddenFromSelect: hidden,
      issues: list.slice(0, 2000).map(x => {
        // Mirrors web/src/stageSongs.ts songPlayable — keep the rule in sync.
        const noMedia = !x.s.hasAudio && !x.s.hasVideo;
        const noLyrics = x.d.issues.includes('no-lyrics');
        return {
          id: x.s.id, artist: x.s.artist, title: x.s.title,
          issues: x.d.issues, audioMs: x.d.audioMs, expectedMs: x.d.expectedMs,
          timingReviewed: x.d.timingReviewed, chart: x.d.chart ?? null,
          selectable: !noMedia && !noLyrics,
          selectReason: noMedia ? 'no audio or video file' : noLyrics ? 'chart has no lyrics' : null,
          dupeOf: x.d.dupeOf ?? null,
        };
      }),
      dupes: (this.dupeGroups ?? []).map(g => ({
        songs: g.map(id => {
          const s = lib.song(id);
          return s ? { id: s.id, artist: s.artist, title: s.title } : { id, artist: '', title: id };
        }),
      })),
      orphans: this.orphans,
    };
  }
}

function probeMs(filePath: string): Promise<number | null> {
  return new Promise(resolve => {
    const child = spawn('ffprobe', ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath]);
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      const v = Number.parseFloat(out.trim());
      resolve(Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : null);
    });
    setTimeout(() => { try { child.kill(); } catch { /* done */ } resolve(null); }, 15_000).unref();
  });
}

export { AUDIO_EXTS as HEALTH_AUDIO_EXTS };
