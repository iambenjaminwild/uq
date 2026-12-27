import type { StageMode } from './api';
import type { SelectSong } from './stageSongs';

/** Shared constants + tiny components used by both StagePhone (chrome: bars,
 *  sheets, profile) and the lazily-loaded StageScreens (phase screens). */

export const COLORS = ['#ec4899', '#38bdf8', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#14b8a6', '#f97316'];
export const AVATARS = ['🎤', '🎸', '🎧', '🌟', '🔥', '👑', '🦊', '🐱', '🦄', '😎', '🤖', '🎵'];
export const REACTIONS = ['🔥', '👏', '❤️', '🎤', '⭐', '🤯'];

export interface SmartPlaylist {
  id: string; icon: string; label: string;
  test?: (s: SelectSong) => boolean;
  sort?: (a: SelectSong, b: SelectSong) => number;
}

/** Library #BPM is the raw UltraStar value — charts >240 are 4× the real tempo
 *  (same heuristic the chart parser uses). Thresholds below are real BPM. */
const realBpm = (s: SelectSong) => {
  const b = s.bpm ?? 0;
  return b > 240 ? b / 4 : b;
};

export const SMART_PLAYLISTS: SmartPlaylist[] = [
  { id: 'top',   icon: 'bi-trophy-fill',       label: 'Top Rated',    test: s => !!s.best,                                 sort: (a, b) => (b.best?.score ?? 0) - (a.best?.score ?? 0) },
  { id: 'quick', icon: 'bi-lightning-fill',    label: 'Quick Hits',   test: s => !!s.lengthMs && s.lengthMs <= 210_000 },
  { id: 'dance', icon: 'bi-music-note-beamed', label: 'Dance Floor',  test: s => realBpm(s) >= 115 },
  { id: 'slow',  icon: 'bi-moon-stars-fill',   label: 'Slow Jams',    test: s => { const b = realBpm(s); return b > 0 && b < 95; } },
  { id: 'easy',  icon: 'bi-emoji-smile',       label: 'Easy Warm-Up', test: s => s.difficulty !== null && s.difficulty <= 2 },
  { id: 'fresh', icon: 'bi-stars',             label: 'Fresh Cuts',   sort: (a, b) => (b.modified ?? 0) - (a.modified ?? 0) },
];

export type MicHealthState = 'quiet' | 'clipping' | 'feedback' | null;

/** Classify a ~2 s window of mic readings into a health hint. `feedback` wins
 *  (a loud, unnaturally steady tone is the classic TV→phone loop), then
 *  `clipping` (meter pegged), then `quiet` (nothing coming through at all). */
export function micHealth(win: readonly { rms: number; midi: number | null }[]): MicHealthState {
  if (win.length < 30) return null;
  const loud = win.filter(r => r.rms >= 0.12);
  if (loud.length >= win.length * 0.8) {
    const voiced = win.filter(r => r.midi != null).map(r => r.midi as number);
    if (voiced.length >= win.length * 0.7 && Math.max(...voiced) - Math.min(...voiced) <= 1) return 'feedback';
  }
  if (win.filter(r => r.rms >= 0.23).length >= win.length * 0.7) return 'clipping';
  if (win.filter(r => r.rms < 0.006).length >= win.length * 0.95) return 'quiet';
  return null;
}

export const MODE_OPTIONS: { id: StageMode; icon: string; name: string; desc: string; playersLabel: string; wip?: boolean }[] = [
  { id: 'karaoke', icon: 'bi-mic-fill', name: 'One at a Time (Solos)', desc: 'Classic solo spotlight', playersLabel: '1–8 Players · + Audience' },
  { id: 'duets', icon: 'bi-people-fill', name: 'Duets Only', desc: 'Split P1 / P2 / Both tracks', playersLabel: '2–8 Players · + Audience' },
  { id: 'duel', icon: 'bi-lightning-charge-fill', name: '1v1 Pitch Duel', desc: 'Head-to-head split lanes', playersLabel: '2–8 Players · + Audience' },
  { id: 'battle', icon: 'bi-trophy-fill', name: 'Song Battles', desc: 'Crowd vote & brackets', playersLabel: '2–8 Players · + Audience' },
  { id: 'minigames', icon: 'bi-controller', name: 'Party Mini-Games', desc: 'Trivia, Finish the Lyric, Medley & more', playersLabel: '1–12 Players · + Audience' },
  { id: 'practice', icon: 'bi-mortarboard-fill', name: 'Practice', desc: 'Solo — slow it down, loop the hard bit', playersLabel: '1 Player' },
  { id: 'uqlive', icon: 'bi-stars', name: 'UQ LIVE!', desc: 'Game show night — spin the wheel, win the jackpot', playersLabel: '2–6 Contestants · + Audience', wip: true },
];

/** Renders a player avatar — UQ LIVE character loops (.mp4) animate, photos/emojis stay static */
export function AvMedia({ url, emoji, name, videoClass }: { url?: string | null; emoji?: string; name: string; videoClass?: string }) {
  if (url && /\.mp4($|\?)/i.test(url)) return <video className={videoClass} src={url} muted loop autoPlay playsInline />;
  if (url) return <img src={url} alt={name} />;
  return <span>{emoji || name.slice(0, 2).toUpperCase()}</span>;
}
