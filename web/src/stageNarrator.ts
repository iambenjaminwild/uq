/**
 * Tony Treble — UQ Stage's comedic musical host & announcer.
 * Uses ElevenLabs natural male voice via POST /api/stage/narrator-tts (cached on server + client
 * so free-plan credits last), with automatic fallback to browser Web Speech if no key is set.
 * Audio-only: no text captions cluttering the TV screen.
 */

export type NarratorMood = 'hype' | 'sass' | 'cheer' | 'countdown' | 'intro';

let enabled = true;
let activeAudio: HTMLAudioElement | null = null;
let speakSeq = 0;
let elevenLabsUnavailableUntil = 0;
const blobCache = new Map<string, string>();

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];

export function setNarratorEnabled(on: boolean) {
  enabled = on;
  if (!on) stopNarrator();
}

export function stopNarrator() {
  speakSeq++;
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch { /* ignore */ }
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
}

function chooseMaleFallbackVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    voices.find(v => /en-(GB|US|AU)/i.test(v.lang) && /Daniel|Arthur|Ryan|George|Guy|Oliver|Google UK English Male|Natural/i.test(v.name))
    ?? voices.find(v => /en-(GB|US|AU)/i.test(v.lang) && /Male/i.test(v.name))
    ?? voices.find(v => /en-(GB|US)/i.test(v.lang))
    ?? voices.find(v => v.lang.startsWith('en'))
    ?? voices[0]
  );
}

function speakBrowserFallback(text: string, mood: NarratorMood, opts: { rate?: number; pitch?: number }) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = chooseMaleFallbackVoice();
    if (voice) u.voice = voice;
    u.rate = opts.rate ?? (mood === 'countdown' ? 1.12 : 1.0);
    u.pitch = opts.pitch ?? (mood === 'countdown' ? 1.0 : 0.92);
    u.volume = 0.95;
    window.speechSynthesis.speak(u);
  } catch { /* speechSynthesis optional */ }
}

async function fetchElevenLabsAudio(text: string): Promise<string | null> {
  const key = text.trim();
  const cached = blobCache.get(key);
  if (cached) return cached;
  if (Date.now() < elevenLabsUnavailableUntil) return null;

  try {
    const res = await fetch('/api/stage/narrator-tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: key }),
    });
    if (res.status === 503) {
      // No key configured yet — back off for 60s before re-checking
      elevenLabsUnavailableUntil = Date.now() + 60_000;
      return null;
    }
    if (!res.ok) {
      elevenLabsUnavailableUntil = Date.now() + 15_000;
      return null;
    }
    const blob = await res.blob();
    if (blob.size < 200) return null;
    const url = URL.createObjectURL(blob);
    // Keep client cache bounded
    if (blobCache.size > 60) {
      const oldest = blobCache.keys().next().value;
      if (oldest) {
        const oldUrl = blobCache.get(oldest);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        blobCache.delete(oldest);
      }
    }
    blobCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}

export function clearNarratorCache() {
  elevenLabsUnavailableUntil = 0;
  for (const url of blobCache.values()) URL.revokeObjectURL(url);
  blobCache.clear();
}

export function speakTony(
  text: string,
  mood: NarratorMood = 'hype',
  opts: { interrupt?: boolean; rate?: number; pitch?: number } = {},
) {
  if (!enabled || !text.trim()) return;
  const seq = ++speakSeq;

  if (opts.interrupt !== false) {
    if (activeAudio) {
      try { activeAudio.pause(); } catch { /* ignore */ }
      activeAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
  }

  void fetchElevenLabsAudio(text).then(url => {
    if (!enabled || seq !== speakSeq) return;
    if (url) {
      const a = new Audio(url);
      a.volume = 0.96;
      activeAudio = a;
      a.onended = () => { if (activeAudio === a) activeAudio = null; };
      a.play().catch(() => {
        if (seq === speakSeq) speakBrowserFallback(text, mood, opts);
      });
    } else {
      speakBrowserFallback(text, mood, opts);
    }
  });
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
        `Nice pipes, ${topName}! ${score.toLocaleString()} points and only a couple of jazz improvisations.`,
        `${topName} brings home ${score.toLocaleString()} points! Crowd approved!`,
      ]);
    }
    if (score >= 3500) {
      return pick([
        `${score.toLocaleString()} points for ${topName}! Look, confidence is ninety percent of karaoke, and you nailed that part.`,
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

  miniGameHub: () => pick([
    "Welcome to Party Mini-Games! Pick Trivia Blitz, Hot Potato Pass the Mic, or Blind Bars!",
    "Time to shake things up! Choose a mini-game or spin the wheel and let chaos decide!",
    "Regular karaoke too easy? Let's test your trivia brains, reflexes, and pitch memory!",
  ]),

  triviaQuestion: (num: number, kind: 'audio' | 'cover' | 'year') => {
    if (kind === 'audio') return `Question ${num}! Ears up — name this track from the clip!`;
    if (kind === 'cover') return `Question ${num}! Eyes on the cover art — who sings this one?`;
    return `Question ${num}! Time-machine check — what year did this banger drop?`;
  },

  triviaReveal: (answer: string, correctCount: number) => {
    if (correctCount === 0) return `Ooh, tough crowd! Nobody nailed it — the answer was ${answer}!`;
    if (correctCount === 1) return `The answer is ${answer}! One sharp music genius got it right!`;
    return `Boom! The answer is ${answer}, and ${correctCount} of you nailed it!`;
  },

  triviaChampion: (name: string, score: number) => pick([
    `Bow down to ${name}, your Music Trivia Champion with ${score.toLocaleString()} points!`,
    `${name} takes the Trivia crown with ${score.toLocaleString()} points! Certified human jukebox!`,
  ]),

  passTheMic: (nextName: string) => pick([
    `Pass the mic! ${nextName}, you're up right now!`,
    `Hot potato! Hand it over — ${nextName}, take the spotlight!`,
    `Switch! ${nextName}, grab the mic and keep it rolling!`,
  ]),

  blindBarsOn: () => pick([
    "Blind Bars activated! Pitch guides off — trust your ears for bonus points!",
    "Lights out on the pitch bars! Sing from memory for extra points!",
  ]),

  blindBarsOff: () => pick([
    "Pitch bars are back! How did your ears hold up?",
    "Guides restored! Nice survival!",
  ]),

  queueUpNext: (title: string, artist: string, singer?: string) => pick([
    singer
      ? `Up next from the queue: "${title}" by ${artist}, requested by ${singer}! Get ready!`
      : `Up next from the queue: "${title}" by ${artist}! Step right up!`,
    singer
      ? `${singer}, you're on deck with "${title}" by ${artist}!`
      : `Next in the queue: "${title}" by ${artist}!`,
  ]),
};
