/**
 * Tony Treble — UQ Stage's comedic musical host & announcer.
 * Uses browser Web Speech API (speechSynthesis) when enabled and broadcasts
 * subtitle quips to the TV speech-bubble banner.
 */

export type NarratorMood = 'hype' | 'sass' | 'cheer' | 'countdown' | 'intro';

export interface NarratorLine {
  id: number;
  text: string;
  mood: NarratorMood;
  at: number;
}

type Listener = (line: NarratorLine | null) => void;

const listeners = new Set<Listener>();
let lineSeq = 1;
let hideTimer: number | null = null;
let enabled = true;

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];

export function setNarratorEnabled(on: boolean) {
  enabled = on;
  if (!on) stopNarrator();
}

export function stopNarrator() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  if (hideTimer) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
  for (const fn of listeners) fn(null);
}

export function onNarratorLine(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function chooseVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  // Prefer a crisp English theatrical/natural voice
  return (
    voices.find(v => /en-(GB|US)/i.test(v.lang) && /Daniel|Arthur|Ryan|Guy|Google UK English Male|Natural/i.test(v.name))
    ?? voices.find(v => /en-(GB|US)/i.test(v.lang))
    ?? voices.find(v => v.lang.startsWith('en'))
    ?? voices[0]
  );
}

export function speakTony(
  text: string,
  mood: NarratorMood = 'hype',
  opts: { interrupt?: boolean; rate?: number; pitch?: number; durationMs?: number } = {},
) {
  if (!enabled || !text.trim()) return;
  const line: NarratorLine = { id: lineSeq++, text, mood, at: Date.now() };
  for (const fn of listeners) fn(line);

  if (hideTimer) window.clearTimeout(hideTimer);
  const hold = opts.durationMs ?? Math.max(3200, Math.min(8500, text.length * 68));
  hideTimer = window.setTimeout(() => {
    hideTimer = null;
    for (const fn of listeners) fn(null);
  }, hold);

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      if (opts.interrupt !== false) window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const voice = chooseVoice();
      if (voice) u.voice = voice;
      u.rate = opts.rate ?? (mood === 'countdown' ? 1.15 : 1.03);
      u.pitch = opts.pitch ?? (mood === 'countdown' ? 1.12 : 1.04);
      u.volume = 0.95;
      window.speechSynthesis.speak(u);
    } catch { /* speechSynthesis optional */ }
  }
}

export const TONY_QUIPS = {
  lobbyWelcome: () => pick([
    "Welcome to UQ Stage! I'm Tony Treble. Scan the QR code and warm up those vocal cords!",
    "Tony Treble here! Grab your phones, scan the screen, and let's see who actually knows the words.",
    "Lights up, mics hot! Scan in on your phone — no shower-singing excuses tonight!",
  ]),

  lobbyIdle: (count: number) => count === 0
    ? pick([
        "Hello? Anyone out there? Even my microphone is getting lonely. Scan that QR code!",
        "Still waiting on singer number one! Don't be shy — auto-tune is strictly forbidden anyway.",
        "I've got all night, folks, though my agent says we should probably get a player in here soon.",
      ])
    : pick([
        `${count} brave soul${count === 1 ? '' : 's'} in the lobby! Anyone else joining before we drop the beat?`,
        "Tap Ready on your phone when you're brave enough — or just keep pretending to tie your shoes.",
        "Tick-tock, superstars! Hit Start when the whole crew is locked in.",
      ]),

  introTutorial: () => [
    "Hey hey! I'm Tony Treble, your host for tonight's UQ Stage showdown!",
    "Pick your game mode, browse songs right from your phone or TV, and sing into your phone or USB mic.",
    "Match the pitch bars, nail the golden notes for double points, and let's make some noise!",
  ],

  narratorPick: (title: string, artist: string) => pick([
    `Can't decide? Leave it to Tony Treble! You're singing "${title}" by ${artist}!`,
    `Executive producer's choice! Step up for "${title}" by ${artist}. No backing out now!`,
    `I spun the totally-real golden wheel and landed on "${title}" by ${artist}!`,
  ]),

  countdown: (n: number) => {
    if (n === 3) return 'Three!';
    if (n === 2) return 'Two!';
    if (n === 1) return 'One!';
    return 'Sing it!';
  },

  results: (topName: string, score: number, isDuetOrDuel: boolean, runnerUp?: string) => {
    if (score >= 8500) {
      return pick([
        `Whoa! ${topName} just dropped ${score.toLocaleString()} points! Somebody call a record label!`,
        `Standing ovation for ${topName}! ${score.toLocaleString()} points — even my pitch meter is blushing.`,
        isDuetOrDuel && runnerUp
          ? `${topName} takes the crown with ${score.toLocaleString()}! Better luck next chorus, ${runnerUp}!`
          : `Absolute vocal royalty! ${topName} crushed it with ${score.toLocaleString()}!`,
      ]);
    }
    if (score >= 6000) {
      return pick([
        `Solid set, ${topName}! ${score.toLocaleString()} points — definitely better than my cousin's wedding band.`,
        `Nice pipes, ${topName}! ${score.toLocaleString()} points and only a couple of "jazz improvisations".`,
        `${topName} brings home ${score.toLocaleString()} points! Crowd approved!`,
      ]);
    }
    if (score >= 3500) {
      return pick([
        `${score.toLocaleString()} points for ${topName}! Look, confidence is 90% of karaoke, and you nailed that part.`,
        `Hey ${topName}, ${score.toLocaleString()} points! Pitch is just a suggestion anyway, right?`,
        `A brave ${score.toLocaleString()} from ${topName}! Next song, turn the passion up to eleven!`,
      ]);
    }
    return pick([
      `${score.toLocaleString()} points, ${topName}! Don't worry — the neighbors definitely heard the enthusiasm.`,
      `Well ${topName}, ${score.toLocaleString()} points! On the bright side, nobody can accuse you of lip-syncing!`,
      `Bold creative reinterpretation by ${topName} for ${score.toLocaleString()} points! Encore?`,
    ]);
  },
};
