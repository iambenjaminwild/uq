import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  api,
  mediaUrl,
  type ChartNote,
  type ChartPhrase,
  type Song,
  type VideoCandidate,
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
  type EditorTab = 'details' | 'lyrics' | 'audio' | 'raw';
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

  // Synced Audio + Music Video preview + Audio/Video repair state
  const [localHasAudio, setLocalHasAudio] = useState(!!song.hasAudio);
  const [localHasVideo, setLocalHasVideo] = useState(!!(song.hasVideo && song.video));
  const hasAudio = localHasAudio;
  const hasLocalVideo = localHasVideo;
  const [audioRev, setAudioRev] = useState(0);
  const [videoRev, setVideoRev] = useState(0);
  const [audioDurS, setAudioDurS] = useState(song.lengthMs ? Math.round(song.lengthMs / 1000) : 0);
  const [playbackRate, setPlaybackRate] = useState<0.75 | 1 | 1.25>(1);
  const [audioInfo, setAudioInfo] = useState<{
    currentFile: string | null;
    exists: boolean;
    sizeBytes: number | null;
    durationS: number | null;
    hasVideo: boolean;
    videoFile: string | null;
    folderFiles: string[];
  } | null>(null);
  const [ytAudioInput, setYtAudioInput] = useState('');
  const [audioBusy, setAudioBusy] = useState('');
  const [resyncBusy, setResyncBusy] = useState(false);
  const [vidSearch, setVidSearch] = useState<{
    loading: boolean;
    results: VideoCandidate[];
    err: string;
    current: string | null;
    audioSeconds: number | null;
  } | null>(null);
  const [ytVideoInput, setYtVideoInput] = useState('');
  const [videoBusy, setVideoBusy] = useState('');
  const [showVideo, setShowVideo] = useState(false);
  const [videoCompat, setVideoCompat] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [playSec, setPlaySec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoGapBusy, setAutoGapBusy] = useState(false);
  const [anchorFirstS, setAnchorFirstS] = useState<number | null>(null);
  const [autoGapInfo, setAutoGapInfo] = useState<{
    suggestedGapMs: number;
    deltaMs: number;
    suggestedBpm?: number;
    bpmIssue?: 'too-fast' | 'too-slow' | null;
    speedReason?: string;
    firstLyricS: number;
    firstLyricText: string;
    source: string;
  } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioUploadRef = useRef<HTMLInputElement | null>(null);
  const phraseRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const togglePlay = () => {
    const master = hasAudio ? audioRef.current : videoRef.current;
    if (!master) return;
    if (master.paused) {
      master.playbackRate = playbackRate;
      void master.play().catch(() => {});
    } else {
      master.pause();
    }
  };

  const seekTo = (sec: number) => {
    const maxS = audioDurS > 0 ? audioDurS : 600;
    const clamped = Math.max(0, Math.min(maxS, sec));
    setPlaySec(clamped);
    if (hasAudio && audioRef.current) {
      audioRef.current.currentTime = clamped;
      syncVideoTo(clamped, !audioRef.current.paused);
    } else if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const seekBy = (delta: number) => seekTo(playSec + delta);

  const cycleSpeed = () => {
    setPlaybackRate(r => (r === 1 ? 0.75 : r === 0.75 ? 1.25 : 1));
  };

  const doResyncLrclib = async () => {
    setResyncBusy(true);
    setErr('');
    setNotice('');
    try {
      const r = await api.songResyncLrclib(song.id);
      setBpm(r.bpm);
      setGapMs(r.gapMs);
      setPhrases(r.phrases);
      setAutoGapInfo(null);
      setNotice(`Re-synced ${r.matchedCount}/${r.totalCount} lines from ${r.source}! Press Play to check, then tap Save changes.`);
    } catch (e) {
      setErr((e as Error).message || 'Could not re-sync lyrics from LRCLIB.');
    } finally {
      setResyncBusy(false);
    }
  };

  const doSearchVideos = () => {
    setVidSearch({ loading: true, results: [], err: '', current: null, audioSeconds: null });
    api.videoSearch(song.id)
      .then(r => setVidSearch({
        loading: false,
        results: r.results,
        err: r.results.length ? '' : 'No YouTube videos found.',
        current: r.current,
        audioSeconds: r.audioSeconds,
      }))
      .catch(e => setVidSearch({
        loading: false,
        results: [],
        err: (e as Error).message,
        current: null,
        audioSeconds: null,
      }));
  };

  const doSetVideo = async (ytidOrUrl: string, download = true) => {
    const raw = ytidOrUrl.trim();
    const m = /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(raw);
    const ytid = m ? m[1] : raw;
    if (!ytid) return;
    setVideoBusy(ytid);
    setErr('');
    setNotice('');
    try {
      const r = await api.setVideo(song.id, ytid, download);
      setLocalHasVideo(true);
      setVideoFailed(false);
      setVideoCompat(false);
      setVideoRev(v => v + 1);
      setVidSearch(null);
      setYtVideoInput('');
      loadAudioInfo();
      onSaved(r.song ?? null);
      setNotice(download ? 'Video downloaded and linked! Tap Video in the player bar to preview it.' : 'Video reference updated.');
    } catch (e) {
      setErr((e as Error).message || 'Could not update music video.');
    } finally {
      setVideoBusy('');
    }
  };

  const doDisableVideo = async () => {
    setVideoBusy('disable');
    setErr('');
    setNotice('');
    try {
      const r = await api.updateSong(song.id, { video: '' });
      setLocalHasVideo(false);
      setShowVideo(false);
      setVideoRev(v => v + 1);
      loadAudioInfo();
      onSaved(r.song ?? null);
      setNotice('Music video disabled for this song.');
    } catch (e) {
      setErr((e as Error).message || 'Could not disable music video.');
    } finally {
      setVideoBusy('');
    }
  };

  /** Adjust BPM while keeping the first lyric locked to its current timestamp. */
  const adjustBpmAnchored = (nextRaw: number, reason?: string) => {
    const nextBpm = Math.max(40, Math.min(280, Math.round(nextRaw * 100) / 100));
    const firstNote = phrases.find(p => p.notes.length > 0)?.notes[0];
    if (firstNote) {
      const curFirstS = beatToSec(firstNote.start, bpm, gapMs);
      const nextGap = Math.max(0, Math.round((curFirstS - firstNote.start * spbFor(nextBpm)) * 1000));
      setGapMs(nextGap);
    }
    setBpm(nextBpm);
    if (reason) setNotice(`${reason} (#BPM → ${nextBpm}). Press Play to check, then Save changes!`);
  };

  /** 2-Point Anchor Sync: lock BOTH 1st lyric start & last lyric start to compute exact #BPM + #GAP! */
  const applyTwoPointAnchor = (lastLyricRealS: number) => {
    if (anchorFirstS == null) return;
    const valid = phrases.filter(p => p.notes.length > 0);
    if (valid.length < 2) return;
    const firstBeat = valid[0].notes[0].start;
    const lastBeat = valid[valid.length - 1].notes[0].start;
    const beatSpan = lastBeat - firstBeat;
    const realSpan = lastLyricRealS - anchorFirstS;
    if (beatSpan <= 0 || realSpan < 10) {
      setErr('Mark the last lyric at least 10 seconds after the first lyric.');
      return;
    }
    // beatSpan * (60 / (nextBpm * 16)) = realSpan  =>  nextBpm = (beatSpan * 60) / (realSpan * 16)
    const rawBpm = (beatSpan * 60) / (realSpan * 16);
    const nextBpm = Math.max(40, Math.min(280, Math.round(rawBpm * 100) / 100));
    const nextGap = Math.max(0, Math.round((anchorFirstS - firstBeat * spbFor(nextBpm)) * 1000));
    setBpm(nextBpm);
    setGapMs(nextGap);
    setAnchorFirstS(null);
    setErr('');
    setNotice(`2-Point Sync locked! Set #BPM → ${nextBpm} and #GAP → ${nextGap}ms so lyrics run from ${fmtSec(anchorFirstS)} to ${fmtSec(lastLyricRealS)}.`);
  };

  const loadAudioInfo = () => {
    api.songAudioInfo(song.id)
      .then(info => {
        setAudioInfo(info);
        if (info.exists) setLocalHasAudio(true);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadAudioInfo();
  }, [song.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
  }, [playbackRate, audioRev]);

  const afterAudioReplaced = (file: string, updated: Song | null, label: string) => {
    setLocalHasAudio(true);
    setAudioRev(r => r + 1);
    loadAudioInfo();
    onSaved(updated);
    setNotice(`${label}: #MP3 set to “${file}”. Press Play above to check timing, then save any #GAP adjustment.`);
  };

  const doReplaceAudioYouTube = async (useSearchFallback = false) => {
    setAudioBusy('youtube');
    setErr('');
    setNotice('');
    try {
      const raw = ytAudioInput.trim();
      const body = !useSearchFallback && raw
        ? (/^https?:\/\/|^[A-Za-z0-9_-]{11}$/.test(raw) ? { url: raw } : { query: raw })
        : { query: `${meta.artist || song.artist} ${meta.title || song.title} official audio` };
      const r = await api.songAudioFromYouTube(song.id, body);
      afterAudioReplaced(r.file, r.song, 'Downloaded from YouTube');
      setYtAudioInput('');
    } catch (e) {
      setErr((e as Error).message || 'Could not download audio from YouTube');
    } finally {
      setAudioBusy('');
    }
  };

  const doUploadAudioFile = async (file: File | undefined) => {
    if (!file) return;
    setAudioBusy('upload');
    setErr('');
    setNotice('');
    try {
      const r = await api.songAudioUpload(song.id, file);
      afterAudioReplaced(r.file, r.song, 'Uploaded audio');
    } catch (e) {
      setErr((e as Error).message || 'Audio upload failed');
    } finally {
      setAudioBusy('');
    }
  };

  const doExtractAudioFromVideo = async () => {
    setAudioBusy('video');
    setErr('');
    setNotice('');
    try {
      const r = await api.songAudioFromVideo(song.id);
      afterAudioReplaced(r.file, r.song, 'Extracted audio from video');
    } catch (e) {
      setErr((e as Error).message || 'Could not extract audio from video');
    } finally {
      setAudioBusy('');
    }
  };

  const doSelectFolderAudio = async (file: string) => {
    setAudioBusy('select');
    setErr('');
    setNotice('');
    try {
      const r = await api.songAudioSelect(song.id, file);
      afterAudioReplaced(r.file, r.song, 'Switched audio file');
    } catch (e) {
      setErr((e as Error).message || 'Could not switch audio file');
    } finally {
      setAudioBusy('');
    }
  };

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
        suggestedBpm?: number;
        bpmIssue?: 'too-fast' | 'too-slow' | null;
        speedReason?: string;
        firstLyricS?: number;
        targetFirstS?: number;
        firstLyricText?: string;
        matchedLine?: string;
        source?: string;
      };
      const firstS = r.firstLyricS ?? r.targetFirstS;
      if (r.found === false || firstS == null || r.suggestedGapMs == null) {
        setNotice(r.message || 'No synced timing reference found online — use 2-Point Anchor Sync or tap "First Lyric NOW".');
        return;
      }
      const deltaMs = r.deltaMs ?? 0;
      const firstText = r.firstLyricText ?? r.matchedLine ?? '';
      const src = r.source ?? 'LRCLIB';
      setAutoGapInfo({
        suggestedGapMs: r.suggestedGapMs,
        deltaMs,
        suggestedBpm: r.suggestedBpm,
        bpmIssue: r.bpmIssue ?? null,
        speedReason: r.speedReason,
        firstLyricS: Number(firstS) || 0,
        firstLyricText: firstText,
        source: src,
      });
      if (Math.abs(deltaMs) < 350 && !r.bpmIssue) {
        setNotice(`Timing & speed look right on track! (${src} starts at ${(Number(firstS) || 0).toFixed(1)}s)`);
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

  /** Shift ONLY this line and every line after it (keeps earlier synced verses untouched). */
  const shiftFromLineToPlayhead = (ph: ChartPhrase) => {
    if (!ph.notes.length) return;
    const curLineStartS = beatToSec(ph.notes[0].start, bpm, gapMs);
    const deltaS = playSec - curLineStartS;
    const deltaBeats = Math.round(deltaS / spbFor(bpm));
    if (!deltaBeats) return;
    const targetBeat = ph.notes[0].start;
    setPhrases(prev => prev.map(p => {
      if (!p.notes.length || p.notes[0].start < targetBeat) return p;
      return {
        ...p,
        notes: p.notes.map(n => ({ ...n, start: Math.max(0, n.start + deltaBeats) })),
      };
    }));
    setNotice(`Shifted this line and all following lines by ${deltaS >= 0 ? '+' : ''}${deltaS.toFixed(2)}s (${deltaBeats > 0 ? '+' : ''}${deltaBeats} beats).`);
  };

  /** Live tap-sync: set #GAP so the very first lyric line starts at the current audio playhead. */
  const tapFirstLyricNow = () => {
    const first = phrases.find(p => p.notes.length > 0);
    if (!first) return;
    syncLineToPlayhead(first);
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
      const parsed = parseUltClient(rawUltDraft, (hasAudio ? audioRef.current : videoRef.current)?.duration || undefined);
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
  const explicitCount = useMemo(() => countExplicit(phrases), [phrases]);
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
          <button
            type="button"
            className="btn small ghost"
            title="Advanced piano-roll editing in UQ Studio"
            onClick={() => { location.hash = `#studio/song/${encodeURIComponent(song.id)}`; }}
          >
            <i className="bi bi-soundwave" /> UQ Studio
          </button>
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
                  key={`${videoSrc}-${videoRev}`}
                  src={`${videoSrc}${videoSrc.includes('?') ? '&' : '?'}v=${videoRev}`}
                  poster={coverSrc ?? undefined}
                  playsInline
                  preload="metadata"
                  muted={hasAudio}
                  onLoadedMetadata={e => {
                    const d = (e.target as HTMLVideoElement).duration;
                    if (!hasAudio && Number.isFinite(d) && d > 0) setAudioDurS(d);
                  }}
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

            {/* Hidden native audio engine driven by custom touch-friendly transport controls */}
            {hasAudio && (
              <audio
                ref={audioRef}
                key={`${song.id}-${audioRev}`}
                preload="metadata"
                playsInline
                src={`${mediaUrl(song.id, 'audio')}?v=${audioRev}`}
                onLoadedMetadata={e => {
                  const d = (e.target as HTMLAudioElement).duration;
                  if (Number.isFinite(d) && d > 0) setAudioDurS(d);
                }}
                onTimeUpdate={e => setPlaySec((e.target as HTMLAudioElement).currentTime)}
                onSeeked={e => {
                  const t = (e.target as HTMLAudioElement).currentTime;
                  setPlaySec(t);
                  syncVideoTo(t, !(e.target as HTMLAudioElement).paused);
                }}
                onPlay={e => {
                  const el = e.target as HTMLAudioElement;
                  el.playbackRate = playbackRate;
                  setIsPlaying(true);
                  syncVideoTo(el.currentTime, true);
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
            )}

            {/* Custom Touch-Friendly Transport Bar */}
            <div className="se-transport">
              <div className="se-transport-top">
                <button
                  type="button"
                  className="se-play-btn"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  onClick={togglePlay}
                >
                  <i className={`bi ${isPlaying ? 'bi-pause-fill' : 'bi-play-fill'}`} />
                </button>
                <button type="button" className="se-skip-btn" title="Back 5 seconds" onClick={() => seekBy(-5)}>
                  <i className="bi bi-arrow-counterclockwise" /> 5s
                </button>
                <button type="button" className="se-skip-btn" title="Forward 5 seconds" onClick={() => seekBy(5)}>
                  5s <i className="bi bi-arrow-clockwise" />
                </button>
                <span className="se-time">
                  {fmtSec(playSec)} <em>/ {fmtSec(audioDurS || audioInfo?.durationS || 0)}</em>
                </span>
                <div className="se-transport-right">
                  <button
                    type="button"
                    className={`chip se-mini-chip${playbackRate !== 1 ? ' active' : ''}`}
                    title="Cycle playback speed (1x / 0.75x / 1.25x)"
                    onClick={cycleSpeed}
                  >
                    {playbackRate}×
                  </button>
                  {phrases.length > 0 && (
                    <button
                      type="button"
                      className="btn small primary se-mini-chip"
                      title="Tap the exact moment the first lyric starts"
                      onClick={tapFirstLyricNow}
                    >
                      <i className="bi bi-bullseye" /> 1st
                    </button>
                  )}
                  {hasLocalVideo && !videoFailed && (
                    <button
                      type="button"
                      className={`chip se-mini-chip${showVideo ? ' active' : ''}`}
                      onClick={() => setShowVideo(v => !v)}
                      title={showVideo ? 'Hide synced video preview' : 'Show synced video preview'}
                    >
                      <i className={`bi ${showVideo ? 'bi-camera-video-fill' : 'bi-camera-video'}`} />
                    </button>
                  )}
                </div>
              </div>
              <input
                type="range"
                className="se-scrubber"
                min={0}
                max={Math.max(1, audioDurS || audioInfo?.durationS || 200)}
                step={0.05}
                value={Math.min(playSec, Math.max(1, audioDurS || audioInfo?.durationS || 200))}
                aria-label="Seek song position"
                onChange={e => seekTo(Number(e.target.value))}
              />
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
            <i className="bi bi-card-heading" /> Details
          </button>
          <button type="button" className={`chip${tab === 'lyrics' ? ' active' : ''}`} onClick={() => switchTab('lyrics')}>
            <i className="bi bi-sliders" /> Lyrics ({phrases.length})
          </button>
          <button type="button" className={`chip${tab === 'audio' ? ' active' : ''}`} onClick={() => switchTab('audio')}>
            <i className="bi bi-film" /> Media &amp; Sync{!hasAudio ? ' !' : ''}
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
        {song.health?.includes('unverified') && (
          <div className="wizard-alerts">
            <div className="notice" style={{ marginBottom: 0 }}>
              <i className="bi bi-hourglass-split" /> Lyrics timing hasn't been reviewed yet — play a verse, check the words land on the music, and save once to mark it checked.
            </div>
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
                  <span className="import-mb-nocov" style={{ width: 62, height: 62, fontSize: '1.5rem' }}><i className="bi bi-disc" /></span>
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
                        onClick={() => {
                          const { phrases: next, stats } = autoFixPhrases(phrases);
                          setPhrases(next);
                          const summary = autoFixSummary(stats);
                          setNotice(summary ? `Auto-fix: ${summary}. Press Play to check, then Save.` : 'Auto-fix ran — the chart was already clean, nothing to change.');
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
                        setNotice(count ? `Masked ${count} explicit word${count === 1 ? '' : 's'} — timings untouched. Press Save to keep it.` : 'No explicit words found.');
                      }}
                    >
                      <i className="bi bi-eye-slash" /> Censor words ({explicitCount})
                    </button>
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
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 5000))}>-5s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 1000))}>-1s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 500))}>-0.5s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 100))}>-0.1s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 100)}>+0.1s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 500)}>+0.5s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 1000)}>+1s</button>
                  <button type="button" className="btn small" onClick={() => setGapMs(g => g + 5000)}>+5s</button>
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
                  title="Smart check: compares start time & lyric speed against synced lyrics and audio length"
                  onClick={() => void doCheckAutoGap()}
                >
                  {autoGapBusy ? <><span className="spinner" /> Checking…</> : <><i className="bi bi-magic" /> Smart Timing &amp; Speed Check</>}
                </button>
              </div>

              {autoGapInfo && (Math.abs(autoGapInfo.deltaMs) >= 350 || !!autoGapInfo.bpmIssue) && (
                <div className="notice smart-sync-banner">
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div>
                      <i className="bi bi-magic" />{' '}
                      {autoGapInfo.speedReason ? (
                        <strong>{autoGapInfo.speedReason}</strong>
                      ) : (
                        <>
                          <strong>{autoGapInfo.source}</strong> starts at <strong>{autoGapInfo.firstLyricS.toFixed(1)}s</strong> (“{autoGapInfo.firstLyricText}”).
                        </>
                      )}
                    </div>
                    <div className="muted small" style={{ marginTop: 4 }}>
                      Suggested fix:{' '}
                      {autoGapInfo.bpmIssue && autoGapInfo.suggestedBpm != null && (
                        <><code>#BPM</code> → <strong>{autoGapInfo.suggestedBpm}</strong>{' · '}</>
                      )}
                      <code>#GAP</code> → <strong>{autoGapInfo.suggestedGapMs}ms</strong>
                      {Math.abs(autoGapInfo.deltaMs) >= 350 ? ` (${autoGapInfo.deltaMs > 0 ? '+' : ''}${(autoGapInfo.deltaMs / 1000).toFixed(1)}s)` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => {
                        if (autoGapInfo.bpmIssue && autoGapInfo.suggestedBpm != null) {
                          setBpm(autoGapInfo.suggestedBpm);
                        }
                        setGapMs(autoGapInfo.suggestedGapMs);
                        setNotice(
                          autoGapInfo.bpmIssue && autoGapInfo.suggestedBpm != null
                            ? `Applied Smart Fix (#BPM → ${autoGapInfo.suggestedBpm}, #GAP → ${autoGapInfo.suggestedGapMs}ms) — press Play to verify, then Save!`
                            : `Applied #GAP: ${autoGapInfo.suggestedGapMs}ms — press Play to verify, then Save!`,
                        );
                        setAutoGapInfo(null);
                      }}
                    >
                      <i className="bi bi-check2" /> Apply Smart Fix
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
                          <>
                            <button
                              type="button"
                              className="btn small"
                              title={`Shift whole song (#GAP) so this line starts at ${fmtSec(playSec)}`}
                              onClick={() => syncLineToPlayhead(ph)}
                            >
                              <i className="bi bi-crosshair" /> Sync All → {fmtSec(playSec)}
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
                          </>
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
          ) : tab === 'audio' ? (() => {
            const allNotes = phrases.flatMap(p => p.notes);
            const firstNoteS = allNotes.length
              ? beatToSec(Math.min(...allNotes.map(n => n.start)), bpm, gapMs)
              : null;
            const lastNoteS = allNotes.length
              ? beatToSec(Math.max(...allNotes.map(n => n.start + n.duration)), bpm, gapMs)
              : null;
            const durS = audioInfo?.durationS ?? (song.lengthMs ? Math.round((song.lengthMs / 1000) * 10) / 10 : null);
            const sizeMb = audioInfo?.sizeBytes ? `${(audioInfo.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : null;
            const lyricsPastEnd = !!(durS && lastNoteS && lastNoteS > durS + 4);
            return (
              <div className="song-editor-audio-tab">
                <input
                  ref={audioUploadRef}
                  type="file"
                  accept="audio/*,.mp3,.m4a,.ogg,.opus,.wav,.flac"
                  style={{ display: 'none' }}
                  onChange={e => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    void doUploadAudioFile(f);
                  }}
                />

                {/* Current Audio Health & Timing Overview */}
                <div className="settings-card">
                  <h4 className="settings-card-title">
                    <i className="bi bi-file-earmark-music-fill" /> Current Audio File
                  </h4>
                  <div className="song-editor-audio-stats">
                    <span className={`badge ${hasAudio ? 'owned' : 'noaudio'}`}>
                      {hasAudio ? 'Audio Ready' : 'Missing Audio'}
                    </span>
                    {audioInfo?.currentFile && <code className="song-editor-file-pill">{audioInfo.currentFile}</code>}
                    {sizeMb && <span className="muted small">{sizeMb}</span>}
                    {durS != null && <span className="muted small">Length: <strong>{fmtSec(durS)}</strong></span>}
                    {firstNoteS != null && <span className="muted small">1st lyric: <strong>{fmtSec(firstNoteS)}</strong></span>}
                    {lastNoteS != null && <span className="muted small">Last lyric: <strong>{fmtSec(lastNoteS)}</strong></span>}
                  </div>
                  {lyricsPastEnd && (
                    <div className="notice error" style={{ marginTop: 8 }}>
                      <i className="bi bi-exclamation-triangle-fill" />{' '}
                      Lyrics end at <strong>{fmtSec(lastNoteS!)}</strong>, which is past the audio length (<strong>{fmtSec(durS!)}</strong>) — your <code>#BPM</code> or <code>#GAP</code> may need adjusting, or the wrong audio version was downloaded.
                    </div>
                  )}
                </div>

                {/* Replace / Fix Audio File */}
                <div className="settings-card">
                  <h4 className="settings-card-title">
                    <i className="bi bi-arrow-repeat" /> Fix or Replace Audio File
                  </h4>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    Wrong track, bad edit, radio intro, or missing MP3? Swap the song&apos;s audio right here without losing your lyrics.
                  </p>

                  <div className="song-editor-audio-row">
                    <input
                      type="text"
                      placeholder="Paste YouTube URL / video ID, or type a search (e.g. Savage Garden To The Moon And Back studio audio)"
                      value={ytAudioInput}
                      onChange={e => setYtAudioInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!!audioBusy}
                      onClick={() => void doReplaceAudioYouTube(false)}
                    >
                      {audioBusy === 'youtube' ? <><span className="spinner" /> Downloading…</> : <><i className="bi bi-youtube" /> Fetch from YouTube</>}
                    </button>
                  </div>

                  <div className="actions" style={{ margin: '10px 0 0', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!!audioBusy}
                      onClick={() => audioUploadRef.current?.click()}
                    >
                      {audioBusy === 'upload' ? <><span className="spinner" /> Uploading…</> : <><i className="bi bi-upload" /> Upload MP3 / Audio File</>}
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!!audioBusy}
                      onClick={() => void doReplaceAudioYouTube(true)}
                    >
                      <i className="bi bi-search" /> Auto-find Official Audio
                    </button>
                    {audioInfo?.hasVideo && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!audioBusy}
                        title={`Extract clean MP3 from ${audioInfo.videoFile}`}
                        onClick={() => void doExtractAudioFromVideo()}
                      >
                        {audioBusy === 'video' ? <><span className="spinner" /> Extracting…</> : <><i className="bi bi-film" /> Extract Audio from Video</>}
                      </button>
                    )}
                  </div>

                  {audioInfo && audioInfo.folderFiles.length > 1 && (
                    <div style={{ marginTop: 12 }}>
                      <div className="muted small" style={{ marginBottom: 6 }}>Other audio files already in this song folder:</div>
                      <div className="song-editor-folder-files">
                        {audioInfo.folderFiles.map(f => {
                          const isCur = f === audioInfo.currentFile;
                          return (
                            <button
                              key={f}
                              type="button"
                              className={`chip${isCur ? ' active' : ''}`}
                              disabled={isCur || !!audioBusy}
                              onClick={() => void doSelectFolderAudio(f)}
                            >
                              <i className={`bi ${isCur ? 'bi-check-circle-fill' : 'bi-file-earmark-music'}`} /> {f}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Change / Fetch / Disable Music Video */}
                <div className="settings-card">
                  <h4 className="settings-card-title">
                    <i className="bi bi-camera-video-fill" /> Music Video
                  </h4>
                  <div className="song-editor-audio-stats" style={{ marginBottom: 10 }}>
                    <span className={`badge ${hasLocalVideo ? 'owned' : ''}`}>
                      {hasLocalVideo ? 'Video Ready' : 'No Local Video'}
                    </span>
                    {audioInfo?.videoFile && <code className="song-editor-file-pill">{audioInfo.videoFile}</code>}
                  </div>
                  <div className="song-editor-audio-row">
                    <input
                      type="text"
                      placeholder="Paste YouTube video URL or 11-char ID…"
                      value={ytVideoInput}
                      onChange={e => setYtVideoInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!ytVideoInput.trim() || !!videoBusy}
                      onClick={() => void doSetVideo(ytVideoInput, true)}
                    >
                      {videoBusy && videoBusy !== 'disable' ? <><span className="spinner" /> Downloading…</> : <><i className="bi bi-download" /> Use Video</>}
                    </button>
                  </div>
                  <div className="actions" style={{ margin: '10px 0 0', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!!videoBusy || !!vidSearch?.loading}
                      onClick={doSearchVideos}
                    >
                      {vidSearch?.loading ? <><span className="spinner" /> Searching YouTube…</> : <><i className="bi bi-search" /> Search YouTube Videos</>}
                    </button>
                    {hasLocalVideo && (
                      <>
                        <button
                          type="button"
                          className={`btn small${showVideo ? ' primary' : ''}`}
                          onClick={() => setShowVideo(v => !v)}
                        >
                          <i className="bi bi-play-btn" /> {showVideo ? 'Hide Preview' : 'Preview Video'}
                        </button>
                        <button
                          type="button"
                          className="btn small danger"
                          disabled={!!videoBusy}
                          onClick={() => void doDisableVideo()}
                        >
                          {videoBusy === 'disable' ? 'Disabling…' : <><i className="bi bi-camera-video-off" /> Disable Video</>}
                        </button>
                      </>
                    )}
                  </div>

                  {vidSearch && !vidSearch.loading && (
                    <div className="se-vid-results">
                      {vidSearch.err && <div className="muted small">{vidSearch.err}</div>}
                      {vidSearch.results.map(v => {
                        const diff = vidSearch.audioSeconds != null && v.duration != null
                          ? Math.abs(v.duration - vidSearch.audioSeconds)
                          : null;
                        return (
                          <div key={v.id} className="se-vid-item">
                            <img src={`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`} alt="" className="se-vid-thumb" />
                            <div className="grow" style={{ minWidth: 0 }}>
                              <div className="se-vid-title">{v.title}</div>
                              <div className="muted small">
                                {v.channel}
                                {v.duration ? ` · ${fmtSec(v.duration)}` : ''}
                                {diff != null && diff <= 5 ? ' · ✓ Length match' : ''}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn small primary"
                              disabled={!!videoBusy}
                              onClick={() => void doSetVideo(v.id, true)}
                            >
                              {videoBusy === v.id ? <span className="spinner" /> : 'Use'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Fast Audio ↔ Lyrics Timing & Speed Sync */}
                <div className="settings-card">
                  <h4 className="settings-card-title">
                    <i className="bi bi-stopwatch" /> Smart Timing &amp; Lyric Speed Fix
                  </h4>
                  <p className="muted small" style={{ margin: '0 0 10px' }}>
                    Lyrics starting early/late or running <strong>too fast / too slow</strong>? Run Smart Check (matches lyric text to synced timestamps), or re-sync every line from LRCLIB.
                  </p>

                  <div className="actions" style={{ margin: '0 0 10px', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={autoGapBusy || resyncBusy}
                      onClick={() => void doCheckAutoGap()}
                    >
                      {autoGapBusy ? <><span className="spinner" /> Checking…</> : <><i className="bi bi-magic" /> Smart Timing &amp; Speed Check</>}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={resyncBusy || autoGapBusy}
                      title="Match & re-time every phrase directly from LRCLIB synced lyrics while preserving vocal pitches"
                      onClick={() => void doResyncLrclib()}
                    >
                      {resyncBusy ? <><span className="spinner" /> Re-syncing…</> : <><i className="bi bi-arrow-repeat" /> Re-sync All Lines (LRCLIB)</>}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={!phrases.length}
                      onClick={tapFirstLyricNow}
                    >
                      <i className="bi bi-bullseye" /> First Lyric NOW ({fmtSec(playSec)})
                    </button>
                    {firstNoteS != null && hasAudio && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => seekAndPlay(firstNoteS)}
                      >
                        <i className="bi bi-play-fill" /> Preview 1st Lyric ({fmtSec(firstNoteS)})
                      </button>
                    )}
                  </div>

                  {autoGapInfo && (Math.abs(autoGapInfo.deltaMs) >= 350 || !!autoGapInfo.bpmIssue) && (
                    <div className="notice smart-sync-banner" style={{ marginBottom: 10 }}>
                      <div style={{ flex: 1, minWidth: 180 }}>
                        <div>
                          <i className="bi bi-magic" />{' '}
                          {autoGapInfo.speedReason ? (
                            <strong>{autoGapInfo.speedReason}</strong>
                          ) : (
                            <><strong>{autoGapInfo.source}</strong> starts at <strong>{autoGapInfo.firstLyricS.toFixed(1)}s</strong>.</>
                          )}
                        </div>
                        <div className="muted small" style={{ marginTop: 4 }}>
                          {autoGapInfo.bpmIssue && autoGapInfo.suggestedBpm != null && (
                            <><code>#BPM</code> → <strong>{autoGapInfo.suggestedBpm}</strong>{' · '}</>
                          )}
                          <code>#GAP</code> → <strong>{autoGapInfo.suggestedGapMs}ms</strong>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn small primary"
                          onClick={() => {
                            if (autoGapInfo.bpmIssue && autoGapInfo.suggestedBpm != null) setBpm(autoGapInfo.suggestedBpm);
                            setGapMs(autoGapInfo.suggestedGapMs);
                            setNotice('Applied Smart Fix — press Play above to verify, then Save changes!');
                            setAutoGapInfo(null);
                          }}
                        >
                          <i className="bi bi-check2" /> Apply Smart Fix
                        </button>
                        <button type="button" className="btn small" onClick={() => setAutoGapInfo(null)}>Dismiss</button>
                      </div>
                    </div>
                  )}

                  {/* Plain-English Lyric Speed Fix (keeps 1st lyric anchored!) */}
                  <div className="song-editor-speed-fix">
                    <div className="muted small" style={{ marginBottom: 6 }}>
                      <strong>Lyrics running too fast or too slow?</strong> (Keeps the first lyric in place)
                    </div>
                    <div className="song-editor-speed-btns">
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm / 2, 'Slowed lyrics to half speed')}>
                        🐢 Way too fast (½×)
                      </button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm * 0.95, 'Slowed lyrics by 5%')}>
                        Slower (-5%)
                      </button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm * 1.05, 'Sped up lyrics by 5%')}>
                        Faster (+5%)
                      </button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm * 2, 'Sped up lyrics to double speed')}>
                        🐇 Way too slow (2×)
                      </button>
                    </div>
                  </div>

                  {/* 2-Point Anchor Sync: tap 1st lyric & last lyric to lock exact BPM + GAP */}
                  {phrases.length >= 2 && (
                    <div className="song-editor-2pt-box">
                      <div className="muted small" style={{ marginBottom: 6 }}>
                        <strong>2-Point Lock</strong> — if lyrics drift over the song, mark when the <strong>1st</strong> and <strong>last</strong> lyrics start:
                      </div>
                      <div className="actions" style={{ margin: 0, flexWrap: 'wrap', gap: 8 }}>
                        <button
                          type="button"
                          className={`btn small${anchorFirstS != null ? ' primary' : ''}`}
                          onClick={() => {
                            setAnchorFirstS(playSec);
                            setNotice(`Marked 1st lyric at ${fmtSec(playSec)} — now scrub near the end and tap "2. Last Lyric NOW"!`);
                          }}
                        >
                          1. First Lyric NOW {anchorFirstS != null ? `(${fmtSec(anchorFirstS)} ✓)` : `(${fmtSec(playSec)})`}
                        </button>
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={anchorFirstS == null}
                          onClick={() => applyTwoPointAnchor(playSec)}
                        >
                          2. Last Lyric NOW ({fmtSec(playSec)}) → Lock Speed
                        </button>
                        {anchorFirstS != null && (
                          <button type="button" className="btn small" onClick={() => setAnchorFirstS(null)}>Reset</button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="chart-global-controls" style={{ margin: '10px 0 0' }}>
                    <label className="chart-num-field">
                      <span>#GAP (ms)</span>
                      <input type="number" step={50} value={gapMs} onChange={e => setGapMs(Math.max(0, Number(e.target.value) || 0))} />
                    </label>
                    <div className="chart-nudge-group">
                      <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 5000))}>-5s</button>
                      <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 1000))}>-1s</button>
                      <button type="button" className="btn small" onClick={() => setGapMs(g => Math.max(0, g - 250))}>-0.25s</button>
                      <button type="button" className="btn small" onClick={() => setGapMs(g => g + 250)}>+0.25s</button>
                      <button type="button" className="btn small" onClick={() => setGapMs(g => g + 1000)}>+1s</button>
                      <button type="button" className="btn small" onClick={() => setGapMs(g => g + 5000)}>+5s</button>
                    </div>
                  </div>

                  <div className="chart-global-controls" style={{ margin: '10px 0 0' }}>
                    <label className="chart-num-field">
                      <span>BPM</span>
                      <input type="number" step={0.5} min={40} max={280} value={bpm} onChange={e => adjustBpmAnchored(Number(e.target.value) || 120)} />
                    </label>
                    <div className="chart-nudge-group">
                      <span className="muted small">Fine BPM:</span>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm - 1)}>-1</button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm - 0.5)}>-0.5</button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm + 0.5)}>+0.5</button>
                      <button type="button" className="btn small" onClick={() => adjustBpmAnchored(bpm + 1)}>+1</button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })() : (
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
