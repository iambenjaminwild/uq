import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  api,
  type ChartNote,
  type ChartPhrase,
  type GeneratedChart,
  type ImportProbe,
  type ImportTools,
  type MbPick,
} from './api';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function pitchLabel(p: number): string {
  const midi = 48 + Math.round(p);
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const oct = Math.floor(midi / 12) - 1;
  return `${name}${oct}`;
}

function spbFor(realBpm: number): number {
  const safe = Math.max(50, Math.min(300, realBpm || 120));
  return 60 / (safe * 4 * 4);
}

function beatToSec(beat: number, realBpm: number, gapMs: number): number {
  return Math.max(0, gapMs / 1000 + beat * spbFor(realBpm));
}

function fmtSec(s: number): string {
  const clamped = Math.max(0, s);
  const m = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function splitWordSyls(word: string): string[] {
  const clean = word.trim();
  if (clean.length <= 3) return [clean];
  const parts: string[] = [];
  const re = /[^aeiouyäöüáéíóúàèìòùâêîôû]*[aeiouyäöüáéíóúàèìòùâêîôû]+(?:[^aeiouyäöüáéíóúàèìòùâêîôû](?![aeiouyäöüáéíóúàèìòùâêîôû]))*/gi;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(clean)) !== null) {
    if (m.index > last) {
      if (parts.length) parts[parts.length - 1] += clean.slice(last, m.index);
      else parts.push(clean.slice(last, m.index));
    }
    parts.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < clean.length) {
    if (parts.length) parts[parts.length - 1] += clean.slice(last);
    else parts.push(clean.slice(last));
  }
  if (parts.length > 1 && /^[a-z]?e[sd]?$/i.test(parts[parts.length - 1])) {
    const tail = parts.pop()!;
    parts[parts.length - 1] += tail;
  }
  return parts.length ? parts : [clean];
}

function lineToSyls(line: string): string[] {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  words.forEach((w, wi) => {
    const syls = splitWordSyls(w);
    syls.forEach((s, si) => {
      out.push(si === syls.length - 1 && wi < words.length - 1 ? `${s} ` : s);
    });
  });
  return out;
}

function phraseText(ph: ChartPhrase): string {
  return ph.notes.map(n => n.text).join('').replace(/\s+/g, ' ').trim();
}

/** Update a phrase's notes from edited line text while keeping timing span and pitch contour. */
function rebuildPhraseFromText(ph: ChartPhrase, nextText: string): ChartPhrase {
  const syls = lineToSyls(nextText);
  if (!syls.length) return { ...ph, notes: [] };
  const old = ph.notes;
  if (!old.length) {
    return {
      ...ph,
      notes: syls.map((text, idx) => ({ start: idx * 2, duration: 2, pitch: 12, type: ':', text })),
    };
  }
  const firstStart = old[0].start;
  const lastEnd = Math.max(firstStart + syls.length, old[old.length - 1].start + old[old.length - 1].duration);
  const totalSpan = Math.max(syls.length, lastEnd - firstStart);
  const totalChars = Math.max(1, syls.reduce((a, s) => a + Math.max(1, s.trim().length), 0));
  let cur = firstStart;
  const notes: ChartNote[] = syls.map((text, idx) => {
    const frac = Math.max(1, text.trim().length) / totalChars;
    const dur = idx === syls.length - 1
      ? Math.max(1, Math.round(lastEnd - cur))
      : Math.max(1, Math.round(totalSpan * frac));
    const sampleIdx = Math.min(old.length - 1, Math.floor((idx / Math.max(1, syls.length)) * old.length));
    const ref = old[sampleIdx];
    const n: ChartNote = {
      start: Math.round(cur),
      duration: dur,
      pitch: ref.pitch,
      type: ref.type,
      text,
      confidence: ref.confidence,
    };
    cur += dur;
    return n;
  });
  return { ...ph, notes };
}

type IssueKind = 'overlap' | 'pitch-jump' | 'low-conf' | 'monotone' | 'artifact' | 'empty';
interface PhraseDiag {
  errors: number;
  warnings: number;
  tags: { kind: IssueKind; label: string; severity: 'error' | 'warn' }[];
  noteIssues: Map<number, { severity: 'error' | 'warn'; label: string }>;
}

const ARTIFACT_RE = /\[(?:music|applause|laughter|instrumental|inaudible)[^\]]*\]|[♪♫♬]/i;

function diagnosePhrases(phrases: ChartPhrase[]): {
  byId: Map<string, PhraseDiag>;
  totalErrors: number;
  totalWarnings: number;
  phrasesWithIssues: number;
} {
  const byId = new Map<string, PhraseDiag>();
  let totalErrors = 0;
  let totalWarnings = 0;
  let phrasesWithIssues = 0;

  let prevPhraseEnd = -Infinity;
  let prevPart = 1;

  for (const ph of phrases) {
    const tags: PhraseDiag['tags'] = [];
    const noteIssues = new Map<number, { severity: 'error' | 'warn'; label: string }>();
    let errors = 0;
    let warnings = 0;
    const addTag = (kind: IssueKind, label: string, severity: 'error' | 'warn') => {
      if (!tags.some(t => t.kind === kind)) tags.push({ kind, label, severity });
    };

    if (!ph.notes.length) {
      errors++;
      addTag('empty', 'Empty line', 'error');
    }

    let lowConfCount = 0;
    const pitches = new Set<number>();

    ph.notes.forEach((n, ni) => {
      pitches.add(Math.round(n.pitch));
      if (!n.text.trim()) {
        errors++;
        noteIssues.set(ni, { severity: 'error', label: 'Empty syllable' });
        addTag('empty', 'Empty syllable', 'error');
      }
      if (ARTIFACT_RE.test(n.text)) {
        warnings++;
        noteIssues.set(ni, { severity: 'warn', label: 'Caption artifact' });
        addTag('artifact', 'Caption artifact', 'warn');
      }
      if (ni > 0) {
        const prev = ph.notes[ni - 1];
        if (n.start < prev.start + prev.duration) {
          errors++;
          noteIssues.set(ni, { severity: 'error', label: 'Overlaps previous note' });
          addTag('overlap', 'Timing overlap', 'error');
        }
        const jump = Math.abs(n.pitch - prev.pitch);
        if (jump > 10) {
          warnings++;
          if (!noteIssues.has(ni)) noteIssues.set(ni, { severity: 'warn', label: `Large pitch jump (${jump} st)` });
          addTag('pitch-jump', 'Large pitch jump', 'warn');
        }
      } else if (ph.part === prevPart && n.start < prevPhraseEnd) {
        errors++;
        noteIssues.set(0, { severity: 'error', label: 'Overlaps previous line' });
        addTag('overlap', 'Line overlap', 'error');
      }

      if (n.confidence !== undefined && n.confidence < 0.45) {
        lowConfCount++;
        if (!noteIssues.has(ni)) noteIssues.set(ni, { severity: 'warn', label: 'Uncertain pitch — check by ear' });
      }
    });

    if (lowConfCount > 0) {
      warnings++;
      addTag('low-conf', `Pitch uncertain (${lowConfCount})`, 'warn');
    }
    if (ph.notes.length >= 4 && pitches.size === 1) {
      warnings++;
      addTag('monotone', 'Flat pitch', 'warn');
    }

    if (ph.notes.length) {
      const last = ph.notes[ph.notes.length - 1];
      prevPhraseEnd = last.start + last.duration;
      prevPart = ph.part;
    }

    totalErrors += errors;
    totalWarnings += warnings;
    if (errors > 0 || warnings > 0) phrasesWithIssues++;
    byId.set(ph.id, { errors, warnings, tags, noteIssues });
  }

  return { byId, totalErrors, totalWarnings, phrasesWithIssues };
}

/** One-click auto-fix: strip artifacts, remove empty notes, fix overlaps, smooth isolated pitch spikes. */
function autoFixPhrases(phrases: ChartPhrase[]): ChartPhrase[] {
  let lastEndByPart: Record<number, number> = { 1: -Infinity, 2: -Infinity };
  const out: ChartPhrase[] = [];
  for (const ph of phrases) {
    let notes = ph.notes
      .map(n => ({
        ...n,
        text: n.text.replace(ARTIFACT_RE, '').replace(/\s{2,}/g, ' '),
      }))
      .filter(n => n.text.trim().length > 0)
      .sort((a, b) => a.start - b.start);

    if (!notes.length) continue;

    // Fix inter-phrase overlap
    const minStart = lastEndByPart[ph.part] ?? -Infinity;
    if (notes[0].start < minStart) {
      const shift = minStart - notes[0].start;
      notes = notes.map(n => ({ ...n, start: n.start + shift }));
    }

    // Fix intra-phrase overlaps
    for (let i = 1; i < notes.length; i++) {
      const prev = notes[i - 1];
      if (notes[i].start < prev.start + prev.duration) {
        const available = notes[i].start - prev.start;
        if (available >= 1) {
          prev.duration = available;
        } else {
          notes[i].start = prev.start + prev.duration;
        }
      }
    }

    // Smooth isolated pitch spikes (> 9 semitones off from neighbors)
    for (let i = 0; i < notes.length; i++) {
      const cur = notes[i];
      const prev = i > 0 ? notes[i - 1] : null;
      const next = i < notes.length - 1 ? notes[i + 1] : null;
      if (prev && next) {
        const mid = Math.round((prev.pitch + next.pitch) / 2);
        if (Math.abs(cur.pitch - prev.pitch) > 9 && Math.abs(cur.pitch - next.pitch) > 9) {
          cur.pitch = mid;
          cur.confidence = Math.max(cur.confidence ?? 0.6, 0.6);
        }
      } else if (prev && Math.abs(cur.pitch - prev.pitch) > 10) {
        while (cur.pitch - prev.pitch > 7) cur.pitch -= 12;
        while (prev.pitch - cur.pitch > 7) cur.pitch += 12;
      }
    }

    const last = notes[notes.length - 1];
    lastEndByPart[ph.part] = last.start + last.duration;
    out.push({ ...ph, notes });
  }
  return out;
}

function serializeUltClient(opts: {
  meta: { artist: string; title: string; album: string; year: string; genre: string; language: string; edition: string };
  bpm: number; gapMs: number; duet: boolean; duetP1: string; duetP2: string;
  phrases: ChartPhrase[];
}): string {
  const ultBpm = Math.round(Math.max(50, Math.min(300, opts.bpm || 120)) * 4 * 100) / 100;
  const hdr = [
    `#ARTIST:${opts.meta.artist}`,
    `#TITLE:${opts.meta.title}`,
    opts.meta.album ? `#ALBUM:${opts.meta.album}` : null,
    `#MP3:song.mp3`,
    `#BPM:${ultBpm}`,
    `#GAP:${Math.round(Math.max(0, opts.gapMs || 0))}`,
    opts.meta.year ? `#YEAR:${opts.meta.year}` : null,
    opts.meta.genre ? `#GENRE:${opts.meta.genre}` : null,
    opts.meta.language ? `#LANGUAGE:${opts.meta.language}` : null,
    opts.meta.edition ? `#EDITION:${opts.meta.edition}` : null,
    opts.duet ? `#DUETSINGERP1:${opts.duetP1}` : null,
    opts.duet ? `#DUETSINGERP2:${opts.duetP2}` : null,
  ].filter(Boolean).join('\n');

  const body: string[] = [];
  const emit = (list: ChartPhrase[]) => {
    list.forEach((ph, idx) => {
      for (const n of ph.notes) {
        body.push(`${n.type} ${Math.round(n.start)} ${Math.max(1, Math.round(n.duration))} ${Math.round(n.pitch)} ${n.text}`);
      }
      if (idx < list.length - 1 && ph.notes.length) {
        const last = ph.notes[ph.notes.length - 1];
        const nextFirst = list[idx + 1].notes[0];
        const brk = nextFirst
          ? Math.max(last.start + last.duration, Math.floor((last.start + last.duration + nextFirst.start) / 2))
          : last.start + last.duration + 1;
        body.push(`- ${brk}`);
      }
    });
  };
  if (opts.duet) {
    const p1 = opts.phrases.filter(p => p.part !== 2);
    const p2 = opts.phrases.filter(p => p.part === 2);
    if (p1.length) { body.push('P1'); emit(p1); }
    if (p2.length) { body.push('P2'); emit(p2); }
  } else {
    emit(opts.phrases);
  }
  body.push('E');
  return `${hdr}\n${body.join('\n')}\n`;
}

function parseUltClient(txt: string): { bpm?: number; gapMs?: number; phrases: ChartPhrase[] } {
  const headers: Record<string, string> = {};
  const phrases: ChartPhrase[] = [];
  let curPart: 1 | 2 = 1;
  let cur: ChartNote[] = [];
  const flush = () => {
    if (cur.length) { phrases.push({ id: `p-${phrases.length}`, part: curPart, notes: cur }); cur = []; }
  };
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '');
    if (line.startsWith('#')) {
      const c = line.indexOf(':');
      if (c > 0) headers[line.slice(1, c).trim().toUpperCase()] = line.slice(c + 1).trim();
      continue;
    }
    const tr = line.trim();
    if (!tr) continue;
    if (/^P1:?$/i.test(tr)) { flush(); curPart = 1; continue; }
    if (/^P2:?$/i.test(tr)) { flush(); curPart = 2; continue; }
    if (tr.startsWith('-')) { flush(); continue; }
    if (tr === 'E') { flush(); break; }
    const m = /^([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s(.*)$/.exec(line);
    if (m) {
      cur.push({
        type: (m[1] === '*' ? '*' : m[1] === 'F' ? 'F' : ':'),
        start: Number(m[2]),
        duration: Math.max(1, Number(m[3])),
        pitch: Number(m[4]),
        text: m[5],
      });
    }
  }
  flush();
  const rawBpm = headers['BPM'] ? parseFloat(headers['BPM'].replace(',', '.')) : NaN;
  const bpm = Number.isFinite(rawBpm) ? Math.round((rawBpm > 240 ? rawBpm / 4 : rawBpm) * 100) / 100 : undefined;
  const gapMs = headers['GAP'] ? Math.round(parseFloat(headers['GAP'].replace(',', '.')) || 0) : undefined;
  return { bpm, gapMs, phrases };
}

const SOURCE_LABELS: Record<GeneratedChart['source'], string> = {
  usdb: 'USDB chart',
  'lrclib-synced': 'Auto-synced lyrics (LRCLIB)',
  'youtube-captions': 'Auto-synced YouTube captions',
  'lrclib-plain': 'Auto lyrics (LRCLIB — untimed)',
  'lyrics-ovh': 'Auto lyrics (lyrics.ovh — untimed)',
  manual: 'Custom lyrics',
  paste: 'Pasted .ult chart',
  blank: 'Blank chart',
};

export function ImportWizard({ onClose, onCreated }: { onClose: () => void; onCreated?: () => void }) {
  type Step = 'url' | 'meta' | 'media' | 'chart' | 'review' | 'done';
  type DuetMode = 'solo' | 'duet' | 'both';
  const STEP_ORDER: Step[] = ['url', 'meta', 'media', 'chart', 'review', 'done'];
  const [step, setStepState] = useState<Step>('url');
  const [stepDir, setStepDir] = useState<'fwd' | 'back'>('fwd');
  const setStep = (next: Step) => {
    setStepState(cur => {
      setStepDir(STEP_ORDER.indexOf(next) >= STEP_ORDER.indexOf(cur) ? 'fwd' : 'back');
      return next;
    });
  };
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [tools, setTools] = useState<ImportTools | null>(null);

  const [url, setUrl] = useState('');
  const [probe, setProbe] = useState<ImportProbe | null>(null);
  const [meta, setMeta] = useState({
    artist: '', title: '', album: '', year: '', genre: '', language: '', edition: '',
  });
  const [coverUrl, setCoverUrl] = useState('');
  const [metaBusy, setMetaBusy] = useState(false);
  const [metaMatched, setMetaMatched] = useState('');
  const [mbPicks, setMbPicks] = useState<MbPick[]>([]);
  const [showAltPicks, setShowAltPicks] = useState(false);
  const [usdbTxt, setUsdbTxt] = useState<{ id: number; txt: string } | null | false>(null);

  const [wantVideo, setWantVideo] = useState(false);
  const [audio, setAudio] = useState('');
  const [audioFile, setAudioFile] = useState('');
  const [videoFile, setVideoFile] = useState<string | null>(null);

  // Chart & interactive lyrics/pitch editor state
  const [chartTab, setChartTab] = useState<'editor' | 'lyrics' | 'raw'>('editor');
  const [chartSource, setChartSource] = useState<GeneratedChart['source']>('blank');
  const [chartSynced, setChartSynced] = useState(false);
  const [pitchAnalyzed, setPitchAnalyzed] = useState(false);
  const [phrases, setPhrases] = useState<ChartPhrase[]>([]);
  const [rawLyricsInput, setRawLyricsInput] = useState('');
  const [rawUltDraft, setRawUltDraft] = useState('');
  const [bpm, setBpm] = useState(120);
  const [gapMs, setGapMs] = useState(1500);
  const [duetMode, setDuetMode] = useState<DuetMode>('solo');
  const duet = duetMode !== 'solo';
  const setDuet = (on: boolean) => setDuetMode(on ? 'duet' : 'solo');
  const [duetP1, setDuetP1] = useState('P1');
  const [duetP2, setDuetP2] = useState('P2');

  const [onlyIssues, setOnlyIssues] = useState(false);
  const [selNote, setSelNote] = useState<{ pid: string; ni: number } | null>(null);
  const [playSec, setPlaySec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const phraseRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Smooth 60fps playhead tracking while audio plays so individual words animate accurately
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      const el = audioRef.current;
      if (el && !el.paused) {
        setPlaySec(el.currentTime);
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying]);

  const duetHint = /\bfeat\.?|\bduet\b|\bvs\.?\b|\bwith\b| & /.test(
    `${meta.artist} ${meta.title}`.toLowerCase(),
  );

  useEffect(() => {
    api.importTools()
      .then(setTools)
      .catch(() => setTools({ ytdlp: false, ffmpeg: false, ultrastar: null, usdbLoggedIn: false }));
  }, []);

  const applyPick = (p: MbPick, preserveExisting = false) => {
    setMeta(m => ({
      artist: preserveExisting && m.artist ? m.artist : (p.artist || m.artist),
      title: preserveExisting && m.title ? m.title : (p.title || m.title),
      album: p.album || m.album,
      year: p.year || m.year,
      genre: p.genre || m.genre,
      language: p.language || m.language,
      edition: p.edition || m.edition,
    }));
    if (p.coverUrl) setCoverUrl(p.coverUrl);
    setMetaMatched(`Auto-filled from ${p.source === 'itunes' ? 'iTunes' : 'MusicBrainz'}`);
  };

  const fetchMetaMatches = async (artist: string, title: string, duration?: number, autoApplyFirst = false) => {
    if (!artist.trim() && !title.trim()) return;
    setMetaBusy(true);
    setErr('');
    try {
      const r = await api.importMb(artist.trim(), title.trim(), duration);
      setMbPicks(r.picks);
      if (r.picks.length > 0) {
        if (autoApplyFirst) {
          applyPick(r.picks[0], false);
          setShowAltPicks(false);
        } else {
          setShowAltPicks(true);
        }
      } else if (!autoApplyFirst) {
        setErr('No metadata matches found — edit the fields manually.');
      }
    } catch (e) {
      if (!autoApplyFirst) setErr((e as Error).message);
    } finally {
      setMetaBusy(false);
    }
  };

  const doProbe = async () => {
    setErr('');
    setBusy(true);
    setBusyMsg('Reading YouTube video…');
    try {
      const p = await api.importProbe(url.trim());
      setProbe(p);
      setMeta({
        artist: p.artist || '',
        title: p.songTitle || p.title || '',
        album: p.album || '',
        year: p.year || '',
        genre: '',
        language: p.language || '',
        edition: '',
      });
      setCoverUrl(p.thumbnail);
      setMetaMatched('');
      setMbPicks([]);
      setUsdbTxt(null);
      setStep('meta');

      // Auto-enrich metadata immediately + check USDB in parallel
      void fetchMetaMatches(p.artist, p.songTitle || p.title, p.duration, true);
      if (p.artist && (p.songTitle || p.title)) {
        api.importUsdbTxt(p.artist, p.songTitle || p.title)
          .then(r => setUsdbTxt(r.found && r.txt ? { id: r.id!, txt: r.txt } : false))
          .catch(() => setUsdbTxt(false));
      } else {
        setUsdbTxt(false);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  const applyGeneratedChart = (ch: GeneratedChart) => {
    setChartSource(ch.source);
    setChartSynced(ch.synced);
    setPitchAnalyzed(ch.pitchAnalyzed);
    setBpm(ch.bpm || 120);
    setGapMs(ch.gapMs ?? 1500);
    setPhrases(ch.phrases);
    setRawLyricsInput(ch.rawLyrics || '');
    if (ch.duet) {
      setDuet(true);
      if (ch.duetP1) setDuetP1(ch.duetP1);
      if (ch.duetP2) setDuetP2(ch.duetP2);
    }
    setSelNote(null);
    setChartTab(ch.phrases.length > 0 ? 'editor' : 'lyrics');
  };

  const doAutoChart = async (opts?: { audioPath?: string; useUsdb?: boolean }) => {
    setErr('');
    setBusy(true);
    setBusyMsg(opts?.useUsdb ? 'Loading USDB chart…' : 'Fetching synced lyrics & analyzing vocal pitch…');
    try {
      const ch = await api.importAutoChart({
        artist: meta.artist.trim(),
        title: meta.title.trim(),
        album: meta.album.trim(),
        durationS: probe?.duration ?? 200,
        url: url.trim(),
        audio: opts?.audioPath ?? audio,
        usdbTxt: opts?.useUsdb && usdbTxt ? usdbTxt.txt : undefined,
        duet,
      });
      applyGeneratedChart(ch);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  const doDownloadAndChart = async () => {
    setErr('');
    setBusy(true);
    setBusyMsg(wantVideo ? 'Downloading audio & video…' : 'Downloading audio…');
    try {
      const r = await api.importDownload(url.trim(), probe?.videoId ?? '', wantVideo);
      setAudio(r.audio);
      setAudioFile(r.audioFile);
      setVideoFile(r.video);
      if (wantVideo && !r.video) {
        setErr('Audio downloaded, but the YouTube music video could not be downloaded.');
      }
      setStep('chart');
      setBusyMsg(usdbTxt ? 'Loading USDB chart…' : 'Generating synced lyrics & vocal pitch…');
      const ch = await api.importAutoChart({
        artist: meta.artist.trim(),
        title: meta.title.trim(),
        album: meta.album.trim(),
        durationS: probe?.duration ?? 200,
        url: url.trim(),
        audio: r.audio,
        usdbTxt: usdbTxt ? usdbTxt.txt : undefined,
        duet,
      });
      applyGeneratedChart(ch);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  const doRebuildFromLyrics = async () => {
    if (!rawLyricsInput.trim()) return;
    setErr('');
    setBusy(true);
    setBusyMsg('Generating timing & analyzing vocal pitch…');
    try {
      const ch = await api.importParseLyrics({
        text: rawLyricsInput,
        bpm,
        gapMs,
        durationS: probe?.duration ?? 200,
        audio,
        duet,
      });
      applyGeneratedChart(ch);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  const doCreate = async () => {
    setErr('');
    setBusy(true);
    setBusyMsg('Saving song to library…');
    try {
      const finalPhrases = chartTab === 'raw' && rawUltDraft.trim()
        ? parseUltClient(rawUltDraft).phrases
        : phrases;
      const body: Record<string, unknown> = {
        artist: meta.artist.trim(),
        title: meta.title.trim(),
        album: meta.album.trim(),
        year: meta.year.trim(),
        genre: meta.genre.trim(),
        language: meta.language.trim(),
        edition: meta.edition.trim(),
        audio,
        video: videoFile,
        coverUrl,
        duration: probe?.duration ?? 200,
        bpm,
        gap: gapMs,
        duet,
        duetMode,
        duetP1,
        duetP2,
      };
      if (chartTab === 'raw' && rawUltDraft.trim()) {
        body.chartTxt = rawUltDraft.trim();
      } else if (finalPhrases.length > 0) {
        body.phrases = finalPhrases;
      } else {
        body.lyrics = rawLyricsInput;
      }
      await api.importCreate(body);
      onCreated?.();
      setStep('done');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  // Live diagnostics
  const diag = useMemo(() => diagnosePhrases(phrases), [phrases]);
  const totalNotes = useMemo(() => phrases.reduce((a, p) => a + p.notes.length, 0), [phrases]);

  // Sync raw .ult draft when switching to raw tab
  const switchChartTab = (next: 'editor' | 'lyrics' | 'raw') => {
    if (chartTab === 'raw' && next !== 'raw' && rawUltDraft.trim()) {
      const parsed = parseUltClient(rawUltDraft);
      if (parsed.phrases.length) {
        setPhrases(parsed.phrases);
        if (parsed.bpm) setBpm(parsed.bpm);
        if (parsed.gapMs !== undefined) setGapMs(parsed.gapMs);
      }
    }
    if (next === 'raw') {
      setRawUltDraft(serializeUltClient({ meta, bpm, gapMs, duet, duetP1, duetP2, phrases }));
    }
    if (next === 'lyrics' && phrases.length && !rawLyricsInput.trim()) {
      setRawLyricsInput(phrases.map(phraseText).join('\n'));
    }
    setChartTab(next);
  };

  // Audio playback helpers
  const seekAndPlay = (sec: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, sec - 0.15);
    void el.play().catch(() => {});
  };

  // Phrase & note mutation helpers
  const updatePhrase = (pid: string, fn: (p: ChartPhrase) => ChartPhrase) => {
    setPhrases(prev => prev.map(p => (p.id === pid ? fn(p) : p)));
  };

  const nudgePhraseMs = (pid: string, deltaMs: number) => {
    const deltaBeats = Math.round((deltaMs / 1000) / spbFor(bpm));
    if (!deltaBeats) return;
    updatePhrase(pid, p => ({
      ...p,
      notes: p.notes.map(n => ({ ...n, start: Math.max(0, n.start + deltaBeats) })),
    }));
  };

  const transposePhrase = (pid: string, delta: number) => {
    updatePhrase(pid, p => ({
      ...p,
      notes: p.notes.map(n => ({ ...n, pitch: Math.max(-12, Math.min(48, n.pitch + delta)) })),
    }));
  };

  const transposeAll = (delta: number) => {
    setPhrases(prev => prev.map(p => ({
      ...p,
      notes: p.notes.map(n => ({ ...n, pitch: Math.max(-12, Math.min(48, n.pitch + delta)) })),
    })));
  };

  const splitPhrase = (pid: string) => {
    setPhrases(prev => {
      const idx = prev.findIndex(p => p.id === pid);
      if (idx === -1) return prev;
      const ph = prev[idx];
      if (ph.notes.length < 2) return prev;
      const mid = Math.ceil(ph.notes.length / 2);
      const a: ChartPhrase = { ...ph, notes: ph.notes.slice(0, mid) };
      const b: ChartPhrase = { id: `p-${Date.now().toString(36)}`, part: ph.part, notes: ph.notes.slice(mid) };
      return [...prev.slice(0, idx), a, b, ...prev.slice(idx + 1)];
    });
  };

  const deletePhrase = (pid: string) => {
    setPhrases(prev => prev.filter(p => p.id !== pid));
    if (selNote?.pid === pid) setSelNote(null);
  };

  const addPhrase = () => {
    const last = phrases[phrases.length - 1];
    const lastEnd = last?.notes.length
      ? last.notes[last.notes.length - 1].start + last.notes[last.notes.length - 1].duration + 4
      : 4;
    const id = `p-${Date.now().toString(36)}`;
    setPhrases(prev => [
      ...prev,
      { id, part: 1, notes: [{ start: lastEnd, duration: 4, pitch: 12, type: ':', text: 'New line' }] },
    ]);
  };

  const updateNote = (pid: string, ni: number, patch: Partial<ChartNote>) => {
    updatePhrase(pid, p => ({
      ...p,
      notes: p.notes.map((n, i) => (i === ni ? { ...n, ...patch, confidence: patch.pitch !== undefined ? 1 : n.confidence } : n)),
    }));
  };

  const deleteNote = (pid: string, ni: number) => {
    updatePhrase(pid, p => ({ ...p, notes: p.notes.filter((_, i) => i !== ni) }));
    setSelNote(null);
  };

  const metaOk = meta.artist.trim() && meta.title.trim();
  const steps: { id: Step; label: string }[] = [
    { id: 'url', label: 'Link' },
    { id: 'meta', label: 'Details' },
    { id: 'media', label: 'Media' },
    { id: 'chart', label: 'Lyrics & Pitch' },
    { id: 'review', label: 'Create' },
  ];
  const stepIdx = step === 'done' ? steps.length : steps.findIndex(s => s.id === step);

  // Determine currently active phrase during audio playback
  const activePhrase = useMemo(() => {
    if (!isPlaying || !phrases.length) return null;
    for (const ph of phrases) {
      if (!ph.notes.length) continue;
      const startS = beatToSec(ph.notes[0].start, bpm, gapMs);
      const last = ph.notes[ph.notes.length - 1];
      const endS = beatToSec(last.start + last.duration, bpm, gapMs);
      if (playSec >= startS - 0.15 && playSec <= endS + 0.35) return ph;
    }
    return null;
  }, [isPlaying, playSec, phrases, bpm, gapMs]);
  const activePhraseId = activePhrase?.id ?? null;

  useEffect(() => {
    if (!isPlaying || !activePhraseId) return;
    phraseRefs.current.get(activePhraseId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [isPlaying, activePhraseId]);

  const visiblePhrases = useMemo(() => {
    if (!onlyIssues) return phrases;
    return phrases.filter(p => {
      const d = diag.byId.get(p.id);
      return d && (d.errors > 0 || d.warnings > 0);
    });
  }, [phrases, onlyIssues, diag]);

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal import-wizard${step === 'chart' ? ' wide' : ''}`}
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3><i className="bi bi-youtube" /> Import from YouTube</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <i className="bi bi-x-lg" />
          </button>
        </div>

        <div className="wizard-steps" aria-label="Import progress">
          {steps.map((st, idx) => {
            const done = stepIdx > idx;
            const now = stepIdx === idx;
            return (
              <div key={st.id} className={`wizard-step${done ? ' done' : ''}${now ? ' now' : ''}`}>
                <span className="wizard-dot">
                  {done ? <i className="bi bi-check-lg" /> : idx + 1}
                </span>
                <span className="wizard-step-label">{st.label}</span>
              </div>
            );
          })}
        </div>

        {(tools && !tools.ytdlp) || err ? (
          <div className="wizard-alerts">
            {tools && !tools.ytdlp && (
              <div className="notice error">
                <i className="bi bi-exclamation-triangle" /> yt-dlp is not installed on the UQ server — the importer can&apos;t read or download YouTube videos.
              </div>
            )}
            {err && <div className="notice error"><i className="bi bi-exclamation-circle" /> {err}</div>}
          </div>
        ) : null}

        {busy && (
          <div className="wizard-busy-banner" role="status" aria-live="polite">
            <div className="wizard-busy-row">
              <span className="eq"><i /><i /><i /></span>
              <span className="wizard-busy-text">{busyMsg || 'Working…'}</span>
            </div>
            <div className="wizard-busy-track"><div className="wizard-busy-bar" /></div>
          </div>
        )}

        <div key={step} className={`wizard-stage ${stepDir}`}>
        {step === 'url' && (
          <div className="wizard-body">
            <p className="muted" style={{ margin: 0 }}>
              Paste a YouTube link — UQ will automatically look up song details, cover art, synced lyrics, and vocal pitch.
            </p>
            <label className="field">
              <span>YouTube URL</span>
              <input
                type="url"
                placeholder="https://www.youtube.com/watch?v=…"
                value={url}
                autoFocus
                onChange={e => setUrl(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && url.trim() && !busy && tools?.ytdlp !== false && doProbe()}
              />
            </label>
            <div className="wizard-footer">
              <button type="button" className="btn" onClick={onClose}>Cancel</button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !url.trim() || tools?.ytdlp === false}
                onClick={doProbe}
              >
                {busy ? <><span className="spinner" /> {busyMsg || 'Reading…'}</> : <>Next <i className="bi bi-arrow-right" /></>}
              </button>
            </div>
          </div>
        )}

        {step === 'meta' && probe && (
          <div className="wizard-body">
            <div className="import-probe-card">
              <img
                src={coverUrl || probe.thumbnail}
                alt=""
                className="import-cover-preview"
                onError={e => { (e.target as HTMLImageElement).src = probe.thumbnail; }}
              />
              <div className="grow">
                <div className="t">{probe.title}</div>
                <div className="s muted small">
                  {probe.uploader} · {Math.floor(probe.duration / 60)}:{String(Math.round(probe.duration % 60)).padStart(2, '0')}
                  {probe.hasSubtitles ? ' · captions available' : ''}
                </div>
                <div className="import-meta-status">
                  {metaBusy ? (
                    <span className="badge"><span className="spinner" style={{ width: 10, height: 10 }} /> Auto-matching metadata…</span>
                  ) : metaMatched ? (
                    <span className="badge owned"><i className="bi bi-stars" /> {metaMatched}</span>
                  ) : null}
                  {usdbTxt && (
                    <span className="badge owned"><i className="bi bi-check-circle" /> USDB chart #{usdbTxt.id} found</span>
                  )}
                </div>
              </div>
            </div>

            <div className="wizard-grid">
              <label className="field">
                <span>Artist *</span>
                <input value={meta.artist} onChange={e => setMeta(m => ({ ...m, artist: e.target.value }))} />
              </label>
              <label className="field">
                <span>Title *</span>
                <input value={meta.title} onChange={e => setMeta(m => ({ ...m, title: e.target.value }))} />
              </label>
              <label className="field">
                <span>Album</span>
                <input value={meta.album} onChange={e => setMeta(m => ({ ...m, album: e.target.value }))} placeholder="Optional" />
              </label>
              <label className="field">
                <span>Year</span>
                <input value={meta.year} onChange={e => setMeta(m => ({ ...m, year: e.target.value }))} placeholder="e.g. 2024" />
              </label>
              <label className="field">
                <span>Genre</span>
                <input value={meta.genre} onChange={e => setMeta(m => ({ ...m, genre: e.target.value }))} placeholder="e.g. Pop, Rock" />
              </label>
              <label className="field">
                <span>Language</span>
                <input value={meta.language} onChange={e => setMeta(m => ({ ...m, language: e.target.value }))} placeholder="e.g. English" />
              </label>
              <label className="field">
                <span>Country / Edition</span>
                <input value={meta.edition} onChange={e => setMeta(m => ({ ...m, edition: e.target.value }))} placeholder="e.g. UK, USA, Germany" />
              </label>
              <label className="field">
                <span>Cover image URL</span>
                <input value={coverUrl} onChange={e => setCoverUrl(e.target.value)} placeholder="Auto-filled" />
              </label>
            </div>

            <div className="import-meta-tools">
              <button
                type="button"
                className="btn small"
                disabled={metaBusy || (!meta.artist.trim() && !meta.title.trim())}
                onClick={() => fetchMetaMatches(meta.artist, meta.title, probe.duration, false)}
              >
                <i className="bi bi-search" /> {metaBusy ? 'Searching…' : 'Search metadata'}
              </button>
              {mbPicks.length > 0 && (
                <button type="button" className="btn small" onClick={() => setShowAltPicks(v => !v)}>
                  <i className={`bi bi-chevron-${showAltPicks ? 'up' : 'down'}`} /> {mbPicks.length} matches
                </button>
              )}
              {coverUrl !== probe.thumbnail && (
                <button type="button" className="btn small" onClick={() => setCoverUrl(probe.thumbnail)}>
                  Use YT thumbnail
                </button>
              )}
            </div>

            {showAltPicks && mbPicks.length > 0 && (
              <div className="import-mb">
                {mbPicks.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    className="import-mb-pick"
                    onClick={() => { applyPick(p, false); setShowAltPicks(false); }}
                  >
                    {p.coverUrl
                      ? <img src={p.coverUrl} alt="" onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden'; }} />
                      : <span className="import-mb-nocov"><i className="bi bi-disc" /></span>}
                    <div className="grow">
                      <div className="t">{p.artist} — {p.title}</div>
                      <div className="s muted small">
                        {[p.album, p.year, p.genre, p.edition].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <span className="badge">{p.source === 'itunes' ? 'iTunes' : 'MB'}</span>
                  </button>
                ))}
              </div>
            )}

            {duetHint && (
              <div className="notice" style={{ marginBottom: 0 }}>
                <i className="bi bi-people" /> Looks like a duet — you can assign Singer 1 / Singer 2 per line in the Lyrics &amp; Pitch step.
              </div>
            )}

            <div className="wizard-footer">
              <button type="button" className="btn" onClick={() => setStep('url')}>Back</button>
              <button type="button" className="btn primary" disabled={!metaOk} onClick={() => setStep('media')}>
                Next <i className="bi bi-arrow-right" />
              </button>
            </div>
          </div>
        )}

        {step === 'media' && (
          <div className="wizard-body">
            <p className="muted" style={{ margin: 0 }}>
              Download the song audio now (<code>#MP3</code>). Right after downloading, UQ will automatically generate synced lyrics and scan vocal pitch.
            </p>
            <label className="wizard-check">
              <input type="checkbox" checked={wantVideo} onChange={e => setWantVideo(e.target.checked)} />
              <span>
                <strong>Also download music video (<code>#VIDEO</code>)</strong>
                <span className="muted small">Plays in USDX and on carousel cards (takes a little longer).</span>
              </span>
            </label>
            {tools && tools.ffmpeg === false && (
              <div className="notice" style={{ marginBottom: 0 }}>
                <i className="bi bi-info-circle" /> <code>ffmpeg</code> was not detected on the server — lyrics will still auto-generate, and you can adjust pitches manually in the editor.
              </div>
            )}
            <div className="wizard-footer">
              <button type="button" className="btn" disabled={busy} onClick={() => setStep('meta')}>Back</button>
              <button type="button" className="btn primary" disabled={busy} onClick={doDownloadAndChart}>
                {busy
                  ? <><span className="spinner" /> {busyMsg || 'Working…'}</>
                  : <><i className="bi bi-download" /> Download &amp; generate lyrics</>}
              </button>
            </div>
          </div>
        )}

        {step === 'chart' && (<>
          {/* Pinned audio player + live word-by-word karaoke preview */}
          {audioFile && (
            <div className="chart-audio-pinned">
              <div className="chart-audio-bar">
                <audio
                  ref={audioRef}
                  controls
                  playsInline
                  src={api.importAudioUrl(audioFile)}
                  onTimeUpdate={e => setPlaySec((e.target as HTMLAudioElement).currentTime)}
                  onSeeked={e => setPlaySec((e.target as HTMLAudioElement).currentTime)}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                />
              </div>
              {isPlaying && activePhrase && (
                <div className="chart-live-karaoke" aria-live="polite">
                  {activePhrase.notes.map((n, ni) => {
                    const ns = beatToSec(n.start, bpm, gapMs);
                    const ne = beatToSec(n.start + n.duration, bpm, gapMs);
                    const isSinging = playSec >= ns - 0.04 && playSec <= ne + 0.06;
                    const isSung = playSec > ne + 0.06;
                    const fill = isSinging
                      ? Math.round(Math.max(0, Math.min(1, (playSec - ns) / Math.max(0.06, ne - ns))) * 100)
                      : isSung ? 100 : 0;
                    return (
                      <span
                        key={ni}
                        className={`k-word${isSinging ? ' singing' : isSung ? ' sung' : ''}${n.type === '*' ? ' golden' : ''}`}
                        style={{ '--fill': `${fill}%` } as React.CSSProperties}
                      >
                        {n.text}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="wizard-body wizard-chart-body">
            {/* Top summary & mode switcher */}
            <div className="chart-toolbar">
              <div className="chart-tabs">
                <button type="button" className={`chip${chartTab === 'editor' ? ' active' : ''}`} onClick={() => switchChartTab('editor')}>
                  <i className="bi bi-sliders" /> Lyrics &amp; Pitch ({phrases.length})
                </button>
                <button type="button" className={`chip${chartTab === 'lyrics' ? ' active' : ''}`} onClick={() => switchChartTab('lyrics')}>
                  <i className="bi bi-text-left" /> Paste / Re-generate
                </button>
                <button type="button" className={`chip${chartTab === 'raw' ? ' active' : ''}`} onClick={() => switchChartTab('raw')}>
                  <i className="bi bi-code-slash" /> Raw .ult
                </button>
              </div>
              <div className="chart-toolbar-right">
                {usdbTxt && chartSource !== 'usdb' && (
                  <button type="button" className="btn small" disabled={busy} onClick={() => doAutoChart({ useUsdb: true })}>
                    <i className="bi bi-stars" /> Use USDB #{usdbTxt.id}
                  </button>
                )}
                <button type="button" className="btn small" disabled={busy} onClick={() => doAutoChart({ useUsdb: false })}>
                  <i className="bi bi-arrow-clockwise" /> Auto-generate
                </button>
              </div>
            </div>

            {/* Status & diagnostics bar */}
            <div className="chart-diag-bar">
              <span className="badge">{SOURCE_LABELS[chartSource]}</span>
              {pitchAnalyzed && <span className="badge owned"><i className="bi bi-soundwave" /> Pitch scanned</span>}
              {!chartSynced && phrases.length > 0 && (
                <span className="badge off-theme"><i className="bi bi-clock-history" /> Estimated timing</span>
              )}
              {diag.totalErrors > 0 && (
                <span className="badge noaudio"><i className="bi bi-x-circle" /> {diag.totalErrors} error{diag.totalErrors === 1 ? '' : 's'}</span>
              )}
              {diag.totalWarnings > 0 && (
                <span className="badge off-theme"><i className="bi bi-exclamation-triangle" /> {diag.totalWarnings} pitch/lyric warning{diag.totalWarnings === 1 ? '' : 's'}</span>
              )}
              {phrases.length > 0 && diag.totalErrors === 0 && diag.totalWarnings === 0 && (
                <span className="badge owned"><i className="bi bi-check-circle" /> Clean chart</span>
              )}
              <div className="chart-diag-actions">
                {diag.phrasesWithIssues > 0 && (
                  <>
                    <button
                      type="button"
                      className={`chip small${onlyIssues ? ' active' : ''}`}
                      onClick={() => setOnlyIssues(v => !v)}
                    >
                      Issues only ({diag.phrasesWithIssues})
                    </button>
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => setPhrases(prev => autoFixPhrases(prev))}
                    >
                      <i className="bi bi-magic" /> Auto-fix
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Global timing & pitch controls */}
            {chartTab === 'editor' && (
              <>
                <div className="chart-global-controls">
                  <label className="chart-num-field">
                    <span>BPM</span>
                    <input type="number" min={50} max={250} value={bpm} onChange={e => setBpm(Number(e.target.value) || 120)} />
                  </label>
                  <label className="chart-num-field">
                    <span>Gap (ms)</span>
                    <input type="number" step={50} value={gapMs} onChange={e => setGapMs(Number(e.target.value) || 0)} />
                  </label>
                  <div className="chart-nudge-group">
                    <span className="muted small">Sync:</span>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 250))}>-250ms</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => g + 250)}>+250ms</button>
                  </div>
                  <div className="chart-nudge-group">
                    <span className="muted small">Pitch:</span>
                    <button type="button" className="btn small" onClick={() => transposeAll(-1)} title="Transpose down 1 semitone">-1 st</button>
                    <button type="button" className="btn small" onClick={() => transposeAll(1)} title="Transpose up 1 semitone">+1 st</button>
                  </div>
                </div>

                {busy ? (
                  <div className="chart-loading"><span className="spinner" /> {busyMsg || 'Generating chart…'}</div>
                ) : phrases.length === 0 ? (
                  <div className="empty" style={{ padding: '24px 12px' }}>
                    No automatic lyrics were found for this video.{' '}
                    <button type="button" className="btn small primary" style={{ marginLeft: 8 }} onClick={() => setChartTab('lyrics')}>
                      Paste lyrics
                    </button>
                  </div>
                ) : (
                  <div className="chart-phrase-list">
                    {visiblePhrases.map((ph, idx) => {
                      const d = diag.byId.get(ph.id);
                      const startS = ph.notes.length ? beatToSec(ph.notes[0].start, bpm, gapMs) : 0;
                      const isNow = activePhraseId === ph.id;
                      const pitches = ph.notes.map(n => n.pitch);
                      const minP = pitches.length ? Math.min(...pitches) : 12;
                      const maxP = pitches.length ? Math.max(...pitches) : 12;
                      const spanP = Math.max(1, maxP - minP);
                      const selectedInPhrase = selNote?.pid === ph.id ? ph.notes[selNote.ni] : null;

                      return (
                        <div
                          key={ph.id}
                          ref={el => {
                            if (el) phraseRefs.current.set(ph.id, el);
                            else phraseRefs.current.delete(ph.id);
                          }}
                          className={`phrase-card${isNow ? ' playing' : ''}${d?.errors ? ' has-error' : d?.warnings ? ' has-warn' : ''}`}
                        >
                          <div className="phrase-head">
                            <button
                              type="button"
                              className="btn small phrase-play-btn"
                              title="Play audio from this line"
                              onClick={() => seekAndPlay(startS)}
                            >
                              <i className="bi bi-play-fill" /> {fmtSec(startS)}
                            </button>
                            <input
                              className="phrase-text-input"
                              value={phraseText(ph)}
                              aria-label={`Line ${idx + 1} lyrics`}
                              onChange={e => updatePhrase(ph.id, p => rebuildPhraseFromText(p, e.target.value))}
                            />
                            {duet && (
                              <button
                                type="button"
                                className={`chip small phrase-part-btn p${ph.part}`}
                                title="Switch singer"
                                onClick={() => updatePhrase(ph.id, p => ({ ...p, part: p.part === 1 ? 2 : 1 }))}
                              >
                                {ph.part === 1 ? duetP1 : duetP2}
                              </button>
                            )}
                          </div>

                          {/* Visual pitch strip: click any syllable to adjust its pitch, timing or text */}
                          <div className="pitch-strip" title="Click a syllable to tweak its pitch, timing or text">
                            {ph.notes.map((n, ni) => {
                              const issue = d?.noteIssues.get(ni);
                              const relY = maxP === minP ? 0.5 : (n.pitch - minP) / spanP;
                              const isSel = selNote?.pid === ph.id && selNote.ni === ni;
                              const ns = beatToSec(n.start, bpm, gapMs);
                              const ne = beatToSec(n.start + n.duration, bpm, gapMs);
                              const isSinging = isPlaying && playSec >= ns - 0.04 && playSec <= ne + 0.06;
                              const isSung = isPlaying && isNow && playSec > ne + 0.06;
                              const fill = isSinging
                                ? Math.round(Math.max(0, Math.min(1, (playSec - ns) / Math.max(0.06, ne - ns))) * 100)
                                : isSung ? 100 : 0;
                              return (
                                <button
                                  key={ni}
                                  type="button"
                                  className={`pitch-pill${isSel ? ' selected' : ''}${isSinging ? ' singing' : isSung ? ' sung' : ''}${issue ? ` issue-${issue.severity}` : ''}${n.type === '*' ? ' golden' : n.type === 'F' ? ' freestyle' : ''}`}
                                  style={{ '--py': `${Math.round((1 - relY) * 14)}px`, '--fill': `${fill}%` } as React.CSSProperties}
                                  title={issue ? `${issue.label} · ${pitchLabel(n.pitch)}` : `${n.text.trim()} · ${pitchLabel(n.pitch)}`}
                                  onClick={() => setSelNote(isSel ? null : { pid: ph.id, ni })}
                                >
                                  <span className="pitch-pill-txt">{n.text.trim() || '␣'}</span>
                                  <span className="pitch-pill-note">{pitchLabel(n.pitch)}</span>
                                </button>
                              );
                            })}
                          </div>

                          {/* Selected note micro-editor */}
                          {selectedInPhrase && selNote && (
                            <div className="note-tweak-bar">
                              <input
                                className="note-tweak-txt"
                                value={selectedInPhrase.text}
                                onChange={e => updateNote(ph.id, selNote.ni, { text: e.target.value })}
                                aria-label="Syllable text"
                              />
                              <div className="note-tweak-ctrl">
                                <span className="muted small">Pitch</span>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { pitch: selectedInPhrase.pitch - 1 })}>▼</button>
                                <strong>{pitchLabel(selectedInPhrase.pitch)}</strong>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { pitch: selectedInPhrase.pitch + 1 })}>▲</button>
                              </div>
                              <div className="note-tweak-ctrl">
                                <span className="muted small">Beat</span>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { start: Math.max(0, selectedInPhrase.start - 1) })}>◀</button>
                                <span>{selectedInPhrase.start}</span>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { start: selectedInPhrase.start + 1 })}>▶</button>
                              </div>
                              <div className="note-tweak-ctrl">
                                <span className="muted small">Len</span>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { duration: Math.max(1, selectedInPhrase.duration - 1) })}>−</button>
                                <span>{selectedInPhrase.duration}</span>
                                <button type="button" className="btn small" onClick={() => updateNote(ph.id, selNote.ni, { duration: selectedInPhrase.duration + 1 })}>+</button>
                              </div>
                              <select
                                className="note-type-sel"
                                value={selectedInPhrase.type}
                                onChange={e => updateNote(ph.id, selNote.ni, { type: e.target.value as ':' | '*' | 'F' })}
                              >
                                <option value=":">Normal</option>
                                <option value="*">Golden ★</option>
                                <option value="F">Freestyle</option>
                              </select>
                              <button type="button" className="icon-btn" title="Delete syllable" onClick={() => deleteNote(ph.id, selNote.ni)}>
                                <i className="bi bi-trash" />
                              </button>
                            </div>
                          )}

                          {/* Phrase footer: issue tags + quick line nudges */}
                          <div className="phrase-foot">
                            <div className="phrase-tags">
                              {d?.tags.map(t => (
                                <span key={t.kind} className={`phrase-tag ${t.severity}`}>
                                  <i className={`bi ${t.severity === 'error' ? 'bi-x-circle' : 'bi-exclamation-triangle'}`} /> {t.label}
                                </span>
                              ))}
                            </div>
                            <div className="phrase-quick-btns">
                              <button type="button" className="btn small" title="Nudge line earlier 100ms" onClick={() => nudgePhraseMs(ph.id, -100)}>◀ 0.1s</button>
                              <button type="button" className="btn small" title="Nudge line later 100ms" onClick={() => nudgePhraseMs(ph.id, 100)}>+0.1s ▶</button>
                              <button type="button" className="btn small" title="Lower line pitch 1 semitone" onClick={() => transposePhrase(ph.id, -1)}>♭</button>
                              <button type="button" className="btn small" title="Raise line pitch 1 semitone" onClick={() => transposePhrase(ph.id, 1)}>♯</button>
                              {ph.notes.length >= 2 && (
                                <button type="button" className="btn small" title="Split line in two" onClick={() => splitPhrase(ph.id)}>Split</button>
                              )}
                              <button type="button" className="icon-btn" title="Delete line" onClick={() => deletePhrase(ph.id)}>
                                <i className="bi bi-trash" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={addPhrase}>
                      <i className="bi bi-plus-lg" /> Add lyric line
                    </button>
                  </div>
                )}
              </>
            )}

            {chartTab === 'lyrics' && (
              <div className="chart-paste-pane">
                <p className="muted small" style={{ margin: 0 }}>
                  Paste plain lyrics, synced <code>[mm:ss.xx]</code> LRC lines, or a full <code>.ult</code> chart. UQ will split syllables, align timing, and scan vocal pitch from the downloaded audio.
                </p>
                <textarea
                  className="wizard-textarea"
                  rows={9}
                  placeholder={'[00:14.50] Is this the real life\n[00:18.20] Is this just fantasy\n\n(or plain lyric lines without timestamps)'}
                  value={rawLyricsInput}
                  onChange={e => setRawLyricsInput(e.target.value)}
                />
                <div className="actions" style={{ margin: 0 }}>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || !rawLyricsInput.trim()}
                    onClick={doRebuildFromLyrics}
                  >
                    {busy ? <><span className="spinner" /> {busyMsg || 'Analyzing…'}</> : <><i className="bi bi-soundwave" /> Generate &amp; analyze pitch</>}
                  </button>
                </div>
              </div>
            )}

            {chartTab === 'raw' && (
              <div className="chart-paste-pane">
                <p className="muted small" style={{ margin: 0 }}>
                  Direct UltraStar Deluxe <code>.txt</code> format — switching back to the visual editor syncs your edits automatically.
                </p>
                <textarea
                  className="wizard-textarea mono"
                  rows={12}
                  value={rawUltDraft}
                  onChange={e => setRawUltDraft(e.target.value)}
                />
              </div>
            )}

            {/* Song version: Original (Solo), Duet, or Both */}
            <div className="wizard-duet-box">
              <div className="wizard-version-head">
                <strong>Version to create</strong>
                <span className="muted small">Create solo, duet, or both linked versions</span>
              </div>
              <div className="wizard-version-pills">
                {([
                  ['solo', 'bi-person-fill', 'Original (Solo)'],
                  ['duet', 'bi-people-fill', 'Duet only'],
                  ['both', 'bi-layers-fill', 'Both Original & Duet'],
                ] as const).map(([mode, icon, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`chip${duetMode === mode ? ' active' : ''}`}
                    onClick={() => setDuetMode(mode)}
                  >
                    <i className={`bi ${icon}`} /> {label}
                  </button>
                ))}
              </div>
              {duet && (
                <div className="wizard-grid" style={{ marginTop: 10 }}>
                  <label className="field">
                    <span>Singer 1</span>
                    <input value={duetP1} onChange={e => setDuetP1(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Singer 2</span>
                    <input value={duetP2} onChange={e => setDuetP2(e.target.value)} />
                  </label>
                </div>
              )}
              {duet && phrases.length > 1 && (
                <button
                  type="button"
                  className="btn small"
                  style={{ marginTop: 8 }}
                  onClick={() => setPhrases(prev => prev.map((p, idx) => ({ ...p, part: idx % 2 === 0 ? 1 : 2 })))}
                >
                  <i className="bi bi-arrow-left-right" /> Alternate lines between {duetP1} &amp; {duetP2}
                </button>
              )}
            </div>
          </div>

          <div className="wizard-footer wizard-footer-pinned">
            <button type="button" className="btn" onClick={() => setStep('media')}>Back</button>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => {
                if (chartTab === 'raw' && rawUltDraft.trim()) {
                  const parsed = parseUltClient(rawUltDraft);
                  if (parsed.phrases.length) setPhrases(parsed.phrases);
                }
                setStep('review');
              }}
            >
              Next <i className="bi bi-arrow-right" />
            </button>
          </div>
        </>)}

        {step === 'review' && (
          <div className="wizard-body">
            <div className="import-probe-card">
              {(coverUrl || probe?.thumbnail) && (
                <img src={coverUrl || probe?.thumbnail} alt="" className="import-cover-preview" />
              )}
              <div className="grow">
                <div className="t">{meta.artist} — {meta.title}</div>
                <div className="s muted small">
                  {[meta.album, meta.year, meta.genre, meta.language, meta.edition].filter(Boolean).join(' · ') || 'No extra tags'}
                </div>
                <div className="import-meta-status">
                  <span className="badge owned"><i className="bi bi-music-note-beamed" /> Audio</span>
                  {videoFile && <span className="badge owned"><i className="bi bi-camera-video" /> Video</span>}
                  {coverUrl && <span className="badge owned"><i className="bi bi-image" /> Cover</span>}
                  {duetMode === 'both' ? (
                    <span className="badge duet"><i className="bi bi-layers-fill" /> Original + Duet ({duetP1} / {duetP2})</span>
                  ) : duet ? (
                    <span className="badge duet"><i className="bi bi-people-fill" /> Duet ({duetP1} / {duetP2})</span>
                  ) : (
                    <span className="badge"><i className="bi bi-person-fill" /> Solo</span>
                  )}
                </div>
              </div>
            </div>

            <dl className="meta-grid" style={{ margin: '4px 0' }}>
              <dt>Version</dt>
              <dd>{duetMode === 'both' ? 'Original (Solo) + Duet (linked)' : duet ? `Duet (${duetP1} / ${duetP2})` : 'Original (Solo)'}</dd>
              <dt>Chart source</dt><dd>{SOURCE_LABELS[chartSource]}</dd>
              <dt>Lyrics &amp; notes</dt><dd>{phrases.length} lines · {totalNotes} notes</dd>
              <dt>BPM / Gap</dt><dd>{bpm} BPM · {gapMs} ms</dd>
              <dt>Pitch check</dt>
              <dd>
                {diag.totalErrors > 0 || diag.totalWarnings > 0
                  ? `${diag.totalErrors} errors, ${diag.totalWarnings} warnings`
                  : 'All clear'}
              </dd>
            </dl>

            <div className="wizard-footer">
              <button type="button" className="btn" disabled={busy} onClick={() => setStep('chart')}>Back to editor</button>
              <button type="button" className="btn primary" disabled={busy} onClick={doCreate}>
                {busy
                  ? <><span className="spinner" /> {busyMsg || 'Creating…'}</>
                  : <><i className="bi bi-check-lg" /> {duetMode === 'both' ? 'Create solo & duet' : 'Create song'}</>}
              </button>
            </div>
          </div>
        )}

        {step === 'done' && (
          <div className="wizard-body">
            <div className="notice" style={{ marginBottom: 0 }}>
              <i className="bi bi-check-circle-fill" />{' '}
              <strong>{meta.artist} — {meta.title}</strong>{' '}
              {duetMode === 'both'
                ? '(Original & Duet versions) have been added to your library and the Imported tracks smart playlist.'
                : 'has been added to your library and the Imported tracks smart playlist.'}
            </div>
            <div className="wizard-footer">
              <button type="button" className="btn primary" onClick={onClose}>Done</button>
            </div>
          </div>
        )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
