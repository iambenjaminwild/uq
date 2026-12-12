import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  api,
  mediaUrl,
  type ChartNote,
  type ChartPhrase,
  type Song,
} from './api';
import {
  autoFixPhrases,
  beatToSec,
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

interface SongEditorModalProps {
  song: Song;
  allSongs: Song[];
  variants: Song[];
  manualIds: string[];
  integrations: { musicbrainz: boolean; autoCover: boolean };
  onLinkVariant: (otherId: string) => Promise<void>;
  onUnlinkVariant: (otherId: string) => Promise<void>;
  onSaved: (updated: Song | null) => void;
  onClose: () => void;
}

export function SongEditorModal({
  song,
  allSongs,
  variants,
  manualIds,
  integrations,
  onLinkVariant,
  onUnlinkVariant,
  onSaved,
  onClose,
}: SongEditorModalProps) {
  type EditorTab = 'details' | 'lyrics' | 'raw';
  const [tab, setTab] = useState<EditorTab>('lyrics');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');

  // Metadata state
  const [meta, setMeta] = useState({
    artist: song.artist,
    title: song.title,
    album: song.album,
    year: song.year,
    genre: song.genre,
    language: song.language,
    edition: '',
    tags: song.tags.join(', '),
    creator: song.creator,
    comment: song.comment ?? '',
  });
  const [mbUrl, setMbUrl] = useState('');
  const [mbBusy, setMbBusy] = useState(false);
  const [linkQuery, setLinkQuery] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);

  // Chart state
  const [bpm, setBpm] = useState(song.bpm ? (song.bpm > 240 ? Math.round((song.bpm / 4) * 100) / 100 : song.bpm) : 120);
  const [gapMs, setGapMs] = useState(0);
  const [duet, setDuetState] = useState(!!song.duet);
  const [duetP1, setDuetP1] = useState('P1');
  const [duetP2, setDuetP2] = useState('P2');
  const [phrases, setPhrases] = useState<ChartPhrase[]>([]);
  const [rawUltDraft, setRawUltDraft] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteLyrics, setPasteLyrics] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [selNote, setSelNote] = useState<{ pid: string; ni: number } | null>(null);

  // Synced Audio + Music Video preview state
  const hasAudio = !!song.hasAudio;
  const hasLocalVideo = !!(song.hasVideo && song.video);
  const [showVideo, setShowVideo] = useState(hasLocalVideo);
  const [videoCompat, setVideoCompat] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [playSec, setPlaySec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoGapBusy, setAutoGapBusy] = useState(false);
  const [autoGapInfo, setAutoGapInfo] = useState<{
    suggestedGapMs: number;
    deltaMs: number;
    firstLyricS: number;
    firstLyricText: string;
    source: string;
  } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const phraseRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const doCheckAutoGap = async () => {
    setAutoGapBusy(true);
    setErr('');
    setAutoGapInfo(null);
    try {
      const r = await api.songAutoGap(song.id) as {
        found?: boolean;
        message?: string;
        suggestedGapMs?: number;
        deltaMs?: number;
        firstLyricS?: number;
        targetFirstS?: number;
        firstLyricText?: string;
        matchedLine?: string;
        source?: string;
      };
      const firstS = r.firstLyricS ?? r.targetFirstS;
      if (r.found === false || firstS == null || r.suggestedGapMs == null) {
        setNotice(r.message || 'No synced timing reference found online — play the song and tap "Set [time]" on line 1 instead.');
        return;
      }
      const deltaMs = r.deltaMs ?? 0;
      const firstText = r.firstLyricText ?? r.matchedLine ?? '';
      const src = r.source ?? 'LRCLIB';
      setAutoGapInfo({
        suggestedGapMs: r.suggestedGapMs,
        deltaMs,
        firstLyricS: Number(firstS) || 0,
        firstLyricText: firstText,
        source: src,
      });
      if (Math.abs(deltaMs) < 350) {
        setNotice(`Timing looks close! (${src} starts at ${(Number(firstS) || 0).toFixed(1)}s, delta ${deltaMs > 0 ? '+' : ''}${deltaMs}ms)`);
      }
    } catch (e) {
      setErr((e as Error).message || 'Could not auto-check lyrics timing.');
    } finally {
      setAutoGapBusy(false);
    }
  };

  const syncLineToPlayhead = (ph: ChartPhrase) => {
    if (!ph.notes.length) return;
    const curLineStartS = beatToSec(ph.notes[0].start, bpm, gapMs);
    const deltaMs = Math.round((playSec - curLineStartS) * 1000);
    const nextGap = Math.max(0, gapMs + deltaMs);
    setGapMs(nextGap);
    setNotice(`Shifted #GAP by ${deltaMs >= 0 ? '+' : ''}${(deltaMs / 1000).toFixed(2)}s → ${nextGap}ms so this line starts at ${fmtSec(playSec)}.`);
  };

  // Load full editable chart for this song
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr('');
    api.songChart(song.id)
      .then(ch => {
        if (!alive) return;
        setMeta({
          artist: ch.meta.artist || song.artist,
          title: ch.meta.title || song.title,
          album: ch.meta.album || song.album,
          year: ch.meta.year || song.year,
          genre: ch.meta.genre || song.genre,
          language: ch.meta.language || song.language,
          edition: ch.meta.edition || '',
          tags: ch.meta.tags || song.tags.join(', '),
          creator: ch.meta.creator || song.creator,
          comment: ch.meta.comment || song.comment || '',
        });
        setBpm(ch.bpm || 120);
        setGapMs(ch.gapMs ?? 0);
        setDuetState(!!ch.duet);
        setDuetP1(ch.duetP1 || 'P1');
        setDuetP2(ch.duetP2 || 'P2');
        setPhrases(ch.phrases);
        setRawUltDraft(ch.rawTxt);
        setPasteLyrics(ch.phrases.map(phraseText).join('\n'));
      })
      .catch(e => {
        if (alive) setErr((e as Error).message || 'Failed to load song chart');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [song.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Smooth 60fps playhead tracking + video sync while playing
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      const master = hasAudio ? audioRef.current : videoRef.current;
      if (master && !master.paused) {
        const t = master.currentTime;
        setPlaySec(t);
        if (hasAudio && showVideo && videoRef.current) {
          const vid = videoRef.current;
          if (Math.abs(vid.currentTime - t) > 0.3 && vid.readyState >= 2) {
            try { vid.currentTime = t; } catch { /* ignore */ }
          }
          if (vid.paused && vid.readyState >= 2) {
            void vid.play().catch(() => {});
          }
        }
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, hasAudio, showVideo]);

  const syncVideoTo = (sec: number, shouldPlay?: boolean) => {
    const vid = videoRef.current;
    if (!vid || !showVideo) return;
    try {
      if (Math.abs(vid.currentTime - sec) > 0.12) vid.currentTime = Math.max(0, sec);
    } catch { /* ignore */ }
    if (shouldPlay === true && vid.paused) void vid.play().catch(() => {});
    if (shouldPlay === false && !vid.paused) vid.pause();
  };

  const seekAndPlay = (sec: number) => {
    const target = Math.max(0, sec - 0.15);
    setPlaySec(target);
    if (hasAudio && audioRef.current) {
      audioRef.current.currentTime = target;
      void audioRef.current.play().catch(() => {});
      syncVideoTo(target, true);
    } else if (videoRef.current) {
      videoRef.current.currentTime = target;
      void videoRef.current.play().catch(() => {});
    }
  };

  const toggleDuet = (on: boolean) => {
    setDuetState(on);
    if (on) {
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

  // Switch between Details, Lyrics & Pitch, and Raw .ult while keeping drafts in sync
  const switchTab = (next: EditorTab) => {
    if (tab === 'raw' && next !== 'raw' && rawUltDraft.trim()) {
      const parsed = parseUltClient(rawUltDraft);
      if (parsed.phrases.length) {
        setPhrases(parsed.phrases);
        if (parsed.bpm) setBpm(parsed.bpm);
        if (parsed.gapMs !== undefined) setGapMs(parsed.gapMs);
        if (parsed.duet !== undefined) setDuetState(parsed.duet);
        if (parsed.duetP1) setDuetP1(parsed.duetP1);
        if (parsed.duetP2) setDuetP2(parsed.duetP2);
      }
    }
    if (next === 'raw') {
      setRawUltDraft(serializeUltClient({ meta, bpm, gapMs, duet, duetP1, duetP2, phrases }));
    }
    setTab(next);
  };

  // Phrase & note mutations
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

  const doAnalyzeLyrics = async () => {
    if (!pasteLyrics.trim()) return;
    setAnalyzing(true);
    setErr('');
    try {
      const ch = await api.analyzeSongLyrics(song.id, {
        text: pasteLyrics,
        bpm,
        gapMs,
        duet,
      });
      setBpm(ch.bpm || bpm);
      setGapMs(ch.gapMs ?? gapMs);
      setPhrases(ch.phrases);
      setShowPasteBox(false);
      setNotice(ch.pitchAnalyzed
        ? 'Re-timed lyrics and analyzed vocal pitch from audio.'
        : 'Re-timed lyrics from pasted text.');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAnalyzing(false);
    }
  };

  const applyMb = async () => {
    if (!mbUrl.trim()) return;
    setMbBusy(true);
    setErr('');
    try {
      const r = await api.applyMusicbrainz(song.id, mbUrl.trim());
      setMeta(m => ({
        ...m,
        artist: r.applied.artist || m.artist,
        title: r.applied.title || m.title,
        album: r.applied.album || m.album,
        year: r.applied.year || m.year,
      }));
      setNotice(`MusicBrainz applied${r.cover ? ' · cover art updated' : ''}.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setMbBusy(false);
    }
  };

  const doSave = async () => {
    setSaving(true);
    setErr('');
    try {
      const payload = tab === 'raw' && rawUltDraft.trim()
        ? { rawTxt: rawUltDraft }
        : {
            meta,
            bpm,
            gapMs,
            duet,
            duetP1,
            duetP2,
            phrases,
          };
      const r = await api.saveSongChart(song.id, payload);
      onSaved(r.song ?? null);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Diagnostics & active phrase tracking
  const diag = useMemo(() => diagnosePhrases(phrases), [phrases]);
  const totalNotes = useMemo(() => phrases.reduce((a, p) => a + p.notes.length, 0), [phrases]);

  const activePhrase = useMemo(() => {
    if (!phrases.length) return null;
    for (const ph of phrases) {
      if (!ph.notes.length) continue;
      const startS = beatToSec(ph.notes[0].start, bpm, gapMs);
      const last = ph.notes[ph.notes.length - 1];
      const endS = beatToSec(last.start + last.duration, bpm, gapMs);
      if (playSec >= startS - 0.15 && playSec <= endS + 0.35) return ph;
    }
    return null;
  }, [playSec, phrases, bpm, gapMs]);
  const activePhraseId = activePhrase?.id ?? null;

  useEffect(() => {
    if (!isPlaying || !activePhraseId || tab !== 'lyrics') return;
    phraseRefs.current.get(activePhraseId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [isPlaying, activePhraseId, tab]);

  const visiblePhrases = useMemo(() => {
    if (!onlyIssues) return phrases;
    return phrases.filter(p => {
      const d = diag.byId.get(p.id);
      return d && (d.errors > 0 || d.warnings > 0);
    });
  }, [phrases, onlyIssues, diag]);

  const coverSrc = song.hasCover ? mediaUrl(song.id, 'cover') : null;
  const videoBase = mediaUrl(song.id, 'video');
  const videoSrc = videoCompat ? `${videoBase}?compat=1` : videoBase;

  return createPortal(
    <div className="modal-backdrop" style={{ zIndex: 62 }} onClick={onClose}>
      <div
        className="modal import-wizard wide song-editor-modal"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3><i className="bi bi-pencil-square" /> Edit song &amp; lyrics</h3>
          <button type="button" className="icon-btn" aria-label="Close editor" onClick={onClose}>
            <i className="bi bi-x-lg" />
          </button>
        </div>

        {/* Pinned live audio + music video + word-by-word karaoke preview bar */}
        {(hasAudio || hasLocalVideo) && (
          <div className="chart-audio-pinned song-editor-media">
            {hasLocalVideo && showVideo && !videoFailed && (
              <div className="song-editor-video-wrap">
                <video
                  ref={videoRef}
                  key={videoSrc}
                  src={videoSrc}
                  poster={coverSrc ?? undefined}
                  playsInline
                  preload="metadata"
                  muted={hasAudio}
                  controls={!hasAudio}
                  onTimeUpdate={!hasAudio ? e => setPlaySec((e.target as HTMLVideoElement).currentTime) : undefined}
                  onSeeked={!hasAudio ? e => setPlaySec((e.target as HTMLVideoElement).currentTime) : undefined}
                  onPlay={!hasAudio ? () => setIsPlaying(true) : undefined}
                  onPause={!hasAudio ? () => setIsPlaying(false) : undefined}
                  onEnded={!hasAudio ? () => setIsPlaying(false) : undefined}
                  onError={() => {
                    if (!videoCompat) setVideoCompat(true);
                    else setVideoFailed(true);
                  }}
                />
                {hasAudio && (
                  <span className="song-editor-vid-badge">
                    <i className="bi bi-camera-video-fill" /> Synced video
                  </span>
                )}
              </div>
            )}

            <div className="song-editor-player-row">
              {hasAudio && (
                <div className="chart-audio-bar" style={{ flex: 1, minWidth: 0 }}>
                  <audio
                    ref={audioRef}
                    controls
                    playsInline
                    src={mediaUrl(song.id, 'audio')}
                    onTimeUpdate={e => setPlaySec((e.target as HTMLAudioElement).currentTime)}
                    onSeeked={e => {
                      const t = (e.target as HTMLAudioElement).currentTime;
                      setPlaySec(t);
                      syncVideoTo(t, !(e.target as HTMLAudioElement).paused);
                    }}
                    onPlay={e => {
                      setIsPlaying(true);
                      syncVideoTo((e.target as HTMLAudioElement).currentTime, true);
                    }}
                    onPause={e => {
                      setIsPlaying(false);
                      syncVideoTo((e.target as HTMLAudioElement).currentTime, false);
                    }}
                    onEnded={() => {
                      setIsPlaying(false);
                      syncVideoTo(0, false);
                    }}
                  />
                </div>
              )}
              {hasLocalVideo && !videoFailed && (
                <button
                  type="button"
                  className={`chip${showVideo ? ' active' : ''}`}
                  style={{ flexShrink: 0 }}
                  onClick={() => setShowVideo(v => !v)}
                  title={showVideo ? 'Hide synced video preview' : 'Show synced video preview'}
                >
                  <i className={`bi ${showVideo ? 'bi-camera-video-fill' : 'bi-camera-video'}`} /> Video
                </button>
              )}
            </div>

            {activePhrase && (isPlaying || playSec > 0) && (
              <div className="chart-live-karaoke" aria-live="polite">
                {duet && (
                  <span className={`editor-live-part p${activePhrase.part}`}>
                    {activePhrase.part === 'both' ? 'Both' : activePhrase.part === 1 ? duetP1 : duetP2}
                  </span>
                )}
                {activePhrase.notes.map((n, ni) => {
                  const ns = beatToSec(n.start, bpm, gapMs);
                  const ne = beatToSec(n.start + n.duration, bpm, gapMs);
                  const isSinging = isPlaying && playSec >= ns - 0.04 && playSec <= ne + 0.06;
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

        {/* Editor section tabs */}
        <div className="song-editor-tabs">
          <button type="button" className={`chip${tab === 'details' ? ' active' : ''}`} onClick={() => switchTab('details')}>
            <i className="bi bi-card-heading" /> Details &amp; Metadata
          </button>
          <button type="button" className={`chip${tab === 'lyrics' ? ' active' : ''}`} onClick={() => switchTab('lyrics')}>
            <i className="bi bi-sliders" /> Lyrics &amp; Pitch ({phrases.length})
          </button>
          <button type="button" className={`chip${tab === 'raw' ? ' active' : ''}`} onClick={() => switchTab('raw')}>
            <i className="bi bi-code-slash" /> Raw .ult
          </button>
        </div>

        {(err || notice) && (
          <div className="wizard-alerts">
            {err && <div className="notice error"><i className="bi bi-exclamation-circle" /> {err}</div>}
            {notice && <div className="notice"><i className="bi bi-check-circle" /> {notice}</div>}
          </div>
        )}

        <div className="wizard-body wizard-chart-body">
          {loading ? (
            <div className="chart-loading"><span className="spinner" /> Loading song chart…</div>
          ) : tab === 'details' ? (
            <>
              {/* Live metadata preview card */}
              <div className="import-probe-card">
                {coverSrc ? (
                  <img src={coverSrc} alt="" className="import-cover-preview" />
                ) : (
                  <span className="import-mb-nocov" style={{ width: 62, height: 62, fontSize: 24 }}><i className="bi bi-disc" /></span>
                )}
                <div className="grow">
                  <div className="t">{meta.title || song.title}</div>
                  <div className="s muted small">
                    {meta.artist || song.artist}
                    {[meta.album, meta.year, meta.genre, meta.language].filter(Boolean).length > 0
                      ? ` · ${[meta.album, meta.year, meta.genre, meta.language].filter(Boolean).join(' · ')}`
                      : ''}
                  </div>
                  <div className="import-meta-status">
                    <span className="badge">{Math.round(bpm)} BPM · {gapMs}ms gap</span>
                    <span className="badge">{phrases.length} lines · {totalNotes} notes</span>
                    {duet && <span className="badge duet"><i className="bi bi-people-fill" /> Duet ({duetP1} / {duetP2})</span>}
                    {meta.tags.split(/[;,]/).map(t => t.trim()).filter(Boolean).slice(0, 3).map(t => (
                      <span key={t} className="badge">{t}</span>
                    ))}
                  </div>
                </div>
              </div>

              {integrations.musicbrainz && (
                <label className="field">
                  <span>MusicBrainz release link <em>— fills metadata + cover art</em></span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      style={{ flex: 1, minWidth: 0 }}
                      value={mbUrl}
                      onChange={e => setMbUrl(e.target.value)}
                      placeholder="https://musicbrainz.org/release/…"
                      onKeyDown={e => e.key === 'Enter' && !mbBusy && mbUrl.trim() && void applyMb()}
                    />
                    <button type="button" className="btn small" style={{ flexShrink: 0 }}
                      onClick={() => void applyMb()} disabled={mbBusy || !mbUrl.trim()}>
                      {mbBusy ? 'Fetching…' : 'Fetch'}
                    </button>
                  </div>
                </label>
              )}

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
                  <input value={meta.album} onChange={e => setMeta(m => ({ ...m, album: e.target.value }))} />
                </label>
                <label className="field">
                  <span>Year</span>
                  <input value={meta.year} onChange={e => setMeta(m => ({ ...m, year: e.target.value }))} />
                </label>
                <label className="field">
                  <span>Genre</span>
                  <input value={meta.genre} onChange={e => setMeta(m => ({ ...m, genre: e.target.value }))} />
                </label>
                <label className="field">
                  <span>Language</span>
                  <input value={meta.language} onChange={e => setMeta(m => ({ ...m, language: e.target.value }))} />
                </label>
                <label className="field">
                  <span>Country / Edition</span>
                  <input value={meta.edition} onChange={e => setMeta(m => ({ ...m, edition: e.target.value }))} />
                </label>
                <label className="field">
                  <span>Tags (comma-separated)</span>
                  <input value={meta.tags} onChange={e => setMeta(m => ({ ...m, tags: e.target.value }))} />
                </label>
                <label className="field">
                  <span>BPM (real tempo)</span>
                  <input type="number" min={50} max={250} value={bpm} onChange={e => setBpm(Number(e.target.value) || 120)} />
                </label>
                <label className="field">
                  <span>Gap (ms)</span>
                  <input type="number" step={50} value={gapMs} onChange={e => setGapMs(Number(e.target.value) || 0)} />
                </label>
              </div>

              <div className="settings-card" style={{ marginTop: 4 }}>
                <h4 className="settings-card-title" style={{ marginBottom: 6 }}><i className="bi bi-link-45deg" /> Linked versions (same song)</h4>
                <p className="muted small" style={{ margin: '0 0 8px' }}>
                  Group solo, duet, live, or remix copies together so they appear as one card with a version switcher.
                </p>
                {variants.length > 1 && (
                  <div className="variant-list" style={{ marginBottom: 8 }}>
                    {variants.filter(v => v.id !== song.id).map(v => (
                      <div key={v.id} className="variant-row">
                        <span className="grow">
                          <strong>{v.title}</strong>
                          <span className="muted small"> — {v.artist}</span>
                        </span>
                        {manualIds.includes(v.id) && (
                          <button type="button" className="btn small" disabled={linkBusy}
                            onClick={async () => { setLinkBusy(true); try { await onUnlinkVariant(v.id); } finally { setLinkBusy(false); } }}>
                            Unlink
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <label className="field" style={{ margin: 0 }}>
                  <span>Link another copy</span>
                  <input value={linkQuery} onChange={e => setLinkQuery(e.target.value)}
                    placeholder="Search library…" />
                </label>
                {linkQuery.trim().length > 1 && (
                  <div className="variant-list" style={{ marginTop: 8 }}>
                    {allSongs
                      .filter(s => s.id !== song.id && !variants.some(v => v.id === s.id))
                      .filter(s => `${s.artist} ${s.title}`.toLowerCase().includes(linkQuery.trim().toLowerCase()))
                      .slice(0, 6)
                      .map(s => (
                        <div key={s.id} className="variant-row">
                          <span className="grow">
                            <strong>{s.title}</strong>
                            <span className="muted small"> — {s.artist}</span>
                          </span>
                          <button type="button" className="btn small primary" disabled={linkBusy}
                            onClick={async () => {
                              setLinkBusy(true);
                              try { await onLinkVariant(s.id); setLinkQuery(''); setNotice('Linked version.'); }
                              finally { setLinkBusy(false); }
                            }}>
                            Link
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </>
          ) : tab === 'lyrics' ? (
            <>
              {/* Status & diagnostics bar */}
              <div className="chart-diag-bar">
                <span className="badge">{phrases.length} lines · {totalNotes} notes</span>
                {diag.totalErrors > 0 && (
                  <span className="badge noaudio"><i className="bi bi-x-circle" /> {diag.totalErrors} error{diag.totalErrors === 1 ? '' : 's'}</span>
                )}
                {diag.totalWarnings > 0 && (
                  <span className="badge off-theme"><i className="bi bi-exclamation-triangle" /> {diag.totalWarnings} warning{diag.totalWarnings === 1 ? '' : 's'}</span>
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
                  <button
                    type="button"
                    className={`btn small${showPasteBox ? ' primary' : ''}`}
                    onClick={() => setShowPasteBox(v => !v)}
                  >
                    <i className="bi bi-text-left" /> {showPasteBox ? 'Close paste' : 'Paste / Re-scan'}
                  </button>
                </div>
              </div>

              {showPasteBox && (
                <div className="settings-card">
                  <p className="muted small" style={{ margin: '0 0 8px' }}>
                    Paste plain lyrics or synced <code>[mm:ss.xx]</code> LRC lines to rebuild timing and scan vocal pitch from this song&apos;s audio.
                  </p>
                  <textarea
                    className="wizard-textarea"
                    rows={6}
                    value={pasteLyrics}
                    onChange={e => setPasteLyrics(e.target.value)}
                    placeholder="[00:14.50] Paste synced LRC or plain lyrics…"
                  />
                  <div className="actions" style={{ margin: '8px 0 0' }}>
                    <button
                      type="button"
                      className="btn small primary"
                      disabled={analyzing || !pasteLyrics.trim()}
                      onClick={() => void doAnalyzeLyrics()}
                    >
                      {analyzing ? <><span className="spinner" /> Analyzing…</> : <><i className="bi bi-soundwave" /> Rebuild &amp; scan pitch</>}
                    </button>
                  </div>
                </div>
              )}

              {/* Global timing & pitch controls */}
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
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 500))}>-500ms</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 100))}>-100ms</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 100)}>+100ms</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 500)}>+500ms</button>
                </div>
                <div className="chart-nudge-group">
                  <span className="muted small">Pitch:</span>
                  <button type="button" className="btn small" onClick={() => transposeAll(-1)}>-1 st</button>
                  <button type="button" className="btn small" onClick={() => transposeAll(1)}>+1 st</button>
                </div>
                <button
                  type="button"
                  className="btn small primary"
                  disabled={autoGapBusy}
                  title="Check LRCLIB synced lyrics to detect if the song's #GAP starts too early or late"
                  onClick={() => void doCheckAutoGap()}
                >
                  {autoGapBusy ? <><span className="spinner" /> Checking…</> : <><i className="bi bi-clock-history" /> Check Start Timing</>}
                </button>
              </div>

              {autoGapInfo && Math.abs(autoGapInfo.deltaMs) >= 350 && (
                <div className="notice" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <span>
                    <i className="bi bi-clock-history" />{' '}
                    <strong>{autoGapInfo.source}</strong> starts at <strong>{autoGapInfo.firstLyricS.toFixed(1)}s</strong> (“{autoGapInfo.firstLyricText}”).
                    Suggested <code>#GAP</code>: <strong>{autoGapInfo.suggestedGapMs}ms</strong> ({autoGapInfo.deltaMs > 0 ? '+' : ''}{(autoGapInfo.deltaMs / 1000).toFixed(1)}s).
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => {
                        setGapMs(autoGapInfo.suggestedGapMs);
                        setNotice(`Applied #GAP: ${autoGapInfo.suggestedGapMs}ms — press Play to verify, then Save!`);
                        setAutoGapInfo(null);
                      }}
                    >
                      Apply {autoGapInfo.suggestedGapMs}ms
                    </button>
                    <button type="button" className="btn small" onClick={() => setAutoGapInfo(null)}>Dismiss</button>
                  </div>
                </div>
              )}

              {/* Duet mode controls */}
              <div className="wizard-duet-box">
                <div className="wizard-version-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <label className="wizard-check" style={{ padding: 0, border: 'none', background: 'transparent' }}>
                    <input type="checkbox" checked={duet} onChange={e => toggleDuet(e.target.checked)} />
                    <span><strong>Duet mode</strong> <span className="muted small">(assign each line to Singer 1, Singer 2, or Both)</span></span>
                  </label>
                </div>
                {duet && (
                  <>
                    <div className="wizard-grid" style={{ marginTop: 8 }}>
                      <label className="field">
                        <span>Singer 1</span>
                        <input value={duetP1} onChange={e => setDuetP1(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>Singer 2</span>
                        <input value={duetP2} onChange={e => setDuetP2(e.target.value)} />
                      </label>
                    </div>
                    {phrases.length > 1 && (
                      <div className="actions" style={{ margin: '8px 0 0', gap: 8 }}>
                        <button
                          type="button"
                          className="btn small primary"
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
                  </>
                )}
              </div>

              {/* Phrase-by-phrase interactive lyric & pitch editor */}
              <div className="chart-phrase-list">
                {visiblePhrases.map((ph, idx) => {
                  const d = diag.byId.get(ph.id);
                  const startS = ph.notes.length ? beatToSec(ph.notes[0].start, bpm, gapMs) : 0;
                  const isNow = activePhraseId === ph.id && isPlaying;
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
                          title="Jump audio & video to this line"
                          disabled={!hasAudio && !hasLocalVideo}
                          onClick={() => seekAndPlay(startS)}
                        >
                          <i className="bi bi-play-fill" /> {fmtSec(startS)}
                        </button>
                        {(hasAudio || hasLocalVideo) && (
                          <button
                            type="button"
                            className="btn small"
                            title={`Shift #GAP so this line starts at current playhead (${fmtSec(playSec)})`}
                            onClick={() => syncLineToPlayhead(ph)}
                          >
                            <i className="bi bi-crosshair" /> Set {fmtSec(playSec)}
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

                      <div className="pitch-strip" title="Click a syllable to tweak pitch, timing or text">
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
            </>
          ) : (
            <div className="chart-paste-pane">
              <p className="muted small" style={{ margin: 0 }}>
                Direct UltraStar Deluxe <code>.txt</code> format — switching back to Lyrics &amp; Pitch syncs your edits automatically.
              </p>
              <textarea
                className="wizard-textarea mono"
                rows={16}
                value={rawUltDraft}
                onChange={e => setRawUltDraft(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="wizard-footer wizard-footer-pinned">
          <button type="button" className="btn" disabled={saving} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn primary"
            disabled={saving || loading || !meta.artist.trim() || !meta.title.trim()}
            onClick={() => void doSave()}
          >
            {saving ? <><span className="spinner" /> Saving…</> : <><i className="bi bi-check-lg" /> Save changes</>}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
