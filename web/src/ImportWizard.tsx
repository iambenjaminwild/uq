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
import {
  autoFixPhrases,
  autoFixSummary,
  beatToSec,
  censorPhrases,
  countExplicit,
  diagnosePhrases,
  extractDuetNames,
  fmtSec,
  parseUltClient,
  phraseText,
  pitchLabel,
  rebuildPhraseFromText,
  serializeUltClient,
  smartAutoAssignDuet,
  spbFor,
} from './chartUtils';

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

export function ImportWizard({ onClose, onCreated, prefill }: { onClose: () => void; onCreated?: () => void; prefill?: { artist?: string; title?: string } }) {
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
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [tools, setTools] = useState<ImportTools | null>(null);

  const [url, setUrl] = useState('');
  const [probe, setProbe] = useState<ImportProbe | null>(null);
  const [meta, setMeta] = useState({
    artist: prefill?.artist ?? '', title: prefill?.title ?? '', album: '', year: '', genre: '', language: '', edition: '',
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
  const [duetMode, setDuetModeState] = useState<DuetMode>('solo');
  const duet = duetMode !== 'solo';
  const [duetP1, setDuetP1] = useState('P1');
  const [duetP2, setDuetP2] = useState('P2');

  const chooseDuetMode = (next: DuetMode) => {
    setDuetModeState(next);
    if (next !== 'solo') {
      if (duetP1 === 'P1' && duetP2 === 'P2') {
        const names = extractDuetNames(meta.artist);
        if (names) { setDuetP1(names[0]); setDuetP2(names[1]); }
      }
      setPhrases(prev => {
        if (prev.length > 1 && !prev.some(p => p.part === 2 || p.part === 'both')) {
          return smartAutoAssignDuet(prev, bpm, gapMs);
        }
        return prev;
      });
    }
  };
  const setDuet = (on: boolean) => chooseDuetMode(on ? 'duet' : 'solo');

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
  const explicitCount = useMemo(() => countExplicit(phrases), [phrases]);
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

  /** Shift the whole song (#GAP) so this line starts at the current playhead. */
  const syncLineToPlayhead = (ph: ChartPhrase) => {
    if (!ph.notes.length) return;
    const curLineStartS = beatToSec(ph.notes[0].start, bpm, gapMs);
    const deltaMs = Math.round((playSec - curLineStartS) * 1000);
    setGapMs(g => Math.max(0, g + deltaMs));
    setNotice(`Shifted #GAP by ${deltaMs >= 0 ? '+' : ''}${(deltaMs / 1000).toFixed(2)}s so this line starts at ${fmtSec(playSec)}.`);
  };

  /** Shift ONLY this line and every line after it — keeps earlier synced lines untouched. */
  const shiftFromLineToPlayhead = (ph: ChartPhrase) => {
    if (!ph.notes.length) return;
    const curLineStartS = beatToSec(ph.notes[0].start, bpm, gapMs);
    const deltaS = playSec - curLineStartS;
    const deltaBeats = Math.round(deltaS / spbFor(bpm));
    if (!deltaBeats) return;
    const targetBeat = ph.notes[0].start;
    setPhrases(prev => prev.map(p => {
      if (!p.notes.length || p.notes[0].start < targetBeat) return p;
      return { ...p, notes: p.notes.map(n => ({ ...n, start: Math.max(0, n.start + deltaBeats) })) };
    }));
    setNotice(`Shifted this line and all following lines by ${deltaS >= 0 ? '+' : ''}${deltaS.toFixed(2)}s.`);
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
                      onClick={() => {
                        const { phrases: next, stats } = autoFixPhrases(phrases);
                        setPhrases(next);
                        const summary = autoFixSummary(stats);
                        setNotice(summary ? `Auto-fix: ${summary}.` : 'Auto-fix ran — the chart was already clean, nothing to change.');
                      }}
                    >
                      <i className="bi bi-magic" /> Auto-fix
                    </button>
                  </>
                )}
                {explicitCount > 0 && (
                  <button
                    type="button"
                    className="btn small"
                    title="Mask explicit words (f***, s***, b***, n*****, m***) in the lyrics — timings stay untouched"
                    onClick={() => {
                      const { phrases: next, count } = censorPhrases(phrases);
                      setPhrases(next);
                      setNotice(count ? `Masked ${count} explicit word${count === 1 ? '' : 's'} — timings untouched.` : 'No explicit words found.');
                    }}
                  >
                    <i className="bi bi-eye-slash" /> Censor words ({explicitCount})
                  </button>
                )}
              </div>
            </div>
            {notice && (
              <div className="notice smart-sync-banner" onClick={() => setNotice('')} style={{ cursor: 'pointer' }}>
                <i className="bi bi-check2-circle" /> {notice} <span className="muted small">(dismiss)</span>
              </div>
            )}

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
                    <span className="muted small">Gap:</span>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 5000))}>-5s</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 1000))}>-1s</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 250))}>-250ms</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 100))}>-100ms</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => g + 100)}>+100ms</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => g + 250)}>+250ms</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => g + 1000)}>+1s</button>
                    <button type="button" className="btn small" onClick={() => setGapMs(g => g + 5000)}>+5s</button>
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
                            <button
                              type="button"
                              className="btn small"
                              title={`Shift whole song (#GAP) so this line starts at ${fmtSec(playSec)}`}
                              onClick={() => syncLineToPlayhead(ph)}
                            >
                              <i className="bi bi-crosshair" /> Sync → {fmtSec(playSec)}
                            </button>
                            {idx > 0 && (
                              <button
                                type="button"
                                className="btn small"
                                title={`Shift ONLY this line and all lines after it to start at ${fmtSec(playSec)} (keeps earlier lines locked)`}
                                onClick={() => shiftFromLineToPlayhead(ph)}
                              >
                                <i className="bi bi-arrow-bar-right" /> From Here
                              </button>
                            )}
                            <input
                              className="phrase-text-input"
                              value={phraseText(ph)}
                              aria-label={`Line ${idx + 1} lyrics`}
                              onChange={e => updatePhrase(ph.id, p => rebuildPhraseFromText(p, e.target.value))}
                            />
                            {duet && (
                              <div className="phrase-part-seg" role="group" aria-label="Singer assignment">
                                <button
                                  type="button"
                                  className={ph.part === 1 ? 'active p1' : ''}
                                  title={`Assign to ${duetP1}`}
                                  onClick={() => updatePhrase(ph.id, p => ({ ...p, part: 1 }))}
                                >
                                  {duetP1}
                                </button>
                                <button
                                  type="button"
                                  className={ph.part === 2 ? 'active p2' : ''}
                                  title={`Assign to ${duetP2}`}
                                  onClick={() => updatePhrase(ph.id, p => ({ ...p, part: 2 }))}
                                >
                                  {duetP2}
                                </button>
                                <button
                                  type="button"
                                  className={ph.part === 'both' ? 'active pboth' : ''}
                                  title="Both singers sing this line together"
                                  onClick={() => updatePhrase(ph.id, p => ({ ...p, part: 'both' }))}
                                >
                                  Both
                                </button>
                              </div>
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
                    onClick={() => chooseDuetMode(mode)}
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
                <div className="actions" style={{ margin: '10px 0 0', gap: 8 }}>
                  <button
                    type="button"
                    className="btn small primary"
                    title="Groups verses by stanza for Singer 1 / Singer 2 and sets repeated choruses to Both"
                    onClick={() => setPhrases(prev => smartAutoAssignDuet(prev, bpm, gapMs))}
                  >
                    <i className="bi bi-stars" /> Smart auto-duet (verses + Both chorus)
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setPhrases(prev => prev.map((p, idx) => ({ ...p, part: idx % 2 === 0 ? 1 : 2 })))}
                  >
                    <i className="bi bi-arrow-left-right" /> Alternate lines
                  </button>
                </div>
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
