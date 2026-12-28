/**
 * Tony Treble — UQ Stage's comedic musical host & announcer.
 * Uses ElevenLabs natural male voice via POST /api/stage/narrator-tts (cached on server + client
 * so free-plan credits last), with automatic fallback to browser Web Speech if no key is set.
 * Optional captions (onTonyCaption) and per-room voice volume/speed via setNarratorPrefs.
 */

export type NarratorMood = 'hype' | 'sass' | 'cheer' | 'countdown' | 'intro';

let enabled = true;
/** False on every TV window except the newest, so a pop-out or second screen doesn't echo Tony */
let voiceOwner = true;
let voiceVolume = 1;
let voiceSpeed = 1;
let captionsOn = false;

export interface TonyCaption { text: string; ms: number }
const captionListeners = new Set<(c: TonyCaption | null) => void>();

/** Subscribe to Tony's spoken lines (null = clear). Returns an unsubscribe function. */
export function onTonyCaption(cb: (c: TonyCaption | null) => void): () => void {
  captionListeners.add(cb);
  return () => { captionListeners.delete(cb); };
}

function emitCaption(c: TonyCaption | null) {
  for (const cb of captionListeners) cb(c);
}

export function setNarratorPrefs(p: { volume?: number; speed?: number; captions?: boolean }) {
  if (typeof p.volume === 'number') voiceVolume = Math.max(0, Math.min(1, p.volume));
  if (typeof p.speed === 'number') voiceSpeed = Math.max(0.75, Math.min(1.4, p.speed));
  if (typeof p.captions === 'boolean') {
    captionsOn = p.captions;
    if (!captionsOn) emitCaption(null);
  }
  if (activeAudio) {
    activeAudio.volume = 0.96 * voiceVolume;
    activeAudio.playbackRate = voiceSpeed;
  }
}
let activeAudio: HTMLAudioElement | null = null;
let speakSeq = 0;
let elevenLabsUnavailableUntil = 0;
const blobCache = new Map<string, string>();

/** No ElevenLabs key on the host — Tony switches to bundled "Player N" clips /
 * the browser voice, so he never has to guess at real player names. */
let keylessMode = false;
export function isTonyKeyless() { return keylessMode; }

let rosterLabels: { re: RegExp; label: string }[] = [];
/** Give Tony the lobby roster so keyless mode can swap names for "Player N". */
export function setTonyRoster(names: string[]) {
  rosterLabels = names
    .filter(n => typeof n === 'string' && n.trim())
    .map((n, i) => ({
      re: new RegExp(`\\b${n.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
      label: `Player ${i + 1}`,
    }))
    .sort((a, b) => b.re.source.length - a.re.source.length);
}
function substituteNames(text: string): string {
  let out = text;
  for (const { re, label } of rosterLabels) out = out.replace(re, label);
  return out;
}

const recentByKey = new Map<string, number[]>();

/** Pick a random line without repeating recent ones for the same category. */
function pickFresh<T>(key: string, arr: T[]): T {
  if (arr.length <= 1) return arr[0];
  const recent = recentByKey.get(key) ?? [];
  const maxRemember = Math.min(arr.length - 1, Math.max(1, Math.floor(arr.length * 0.65)));
  const pool: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    if (!recent.includes(i)) pool.push(i);
  }
  const chosen = pool.length ? pool[Math.floor(Math.random() * pool.length)] : Math.floor(Math.random() * arr.length);
  recent.push(chosen);
  while (recent.length > maxRemember) recent.shift();
  recentByKey.set(key, recent);
  return arr[chosen];
}

export function setNarratorEnabled(on: boolean) {
  enabled = on;
  if (!on) stopNarrator();
}

export function setNarratorVoiceOwner(on: boolean) {
  voiceOwner = on;
  if (!on) stopNarrator();
}

export function isNarratorVoiceOwner() {
  return voiceOwner;
}

/** True while Tony's audio (ElevenLabs or Web Speech) is actually playing */
export function isTonySpeaking() {
  if (activeAudio && !activeAudio.paused) return true;
  return typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking;
}

/** While a song is playing Tony stays silent — never talks over a singer. */
let songActiveFlag = false;
export function setTonySongActive(on: boolean) {
  if (songActiveFlag === on) return;
  songActiveFlag = on;
  if (!on) return;
  // Cut any in-flight speech the moment a song starts
  speakSeq++;
  if (activeAudio) {
    fadeOutAudio(activeAudio);
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  setTonySpeaking(false);
}

/* --- Speaking-state listeners: stage audio ducks under Tony's voice --- */
type DuckListener = (speaking: boolean) => void;
const duckListeners = new Set<DuckListener>();
let tonySpeakingFlag = false;
export function onTonySpeaking(fn: DuckListener): () => void {
  duckListeners.add(fn);
  return () => { duckListeners.delete(fn); };
}
function setTonySpeaking(v: boolean) {
  if (tonySpeakingFlag === v) return;
  tonySpeakingFlag = v;
  duckListeners.forEach(f => { try { f(v); } catch { /* listener must not break narration */ } });
}

/** Warm the voice cache so a timed line starts on cue */
export function prefetchTony(text: string) {
  if (enabled && voiceOwner && voiceVolume > 0) {
    void fetchElevenLabsAudio(keylessMode ? substituteNames(text) : text);
  }
}

export function stopNarrator() {
  speakSeq++;
  setTonySpeaking(false);
  emitCaption(null);
  if (activeAudio) {
    fadeOutAudio(activeAudio);
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }
}

/** Fade a playing clip out fast before dropping it — an instant pause cuts
 *  Tony mid-word, which reads as a broken/abrupt ending. */
function fadeOutAudio(a: HTMLAudioElement, ms = 160): void {
  const v0 = a.volume;
  const t0 = performance.now();
  const iv = window.setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    a.volume = v0 * (1 - k);
    if (k >= 1) { window.clearInterval(iv); try { a.pause(); } catch { /* ignore */ } }
  }, 40);
}

function chooseMaleFallbackVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    // Tony is Australian — prefer en-AU voices so the accent never slips
    voices.find(v => /en-AU/i.test(v.lang) && /Male|Lee|Matilda|Karen|Gordon|Russell/i.test(v.name))
    ?? voices.find(v => /en-AU/i.test(v.lang))
    ?? voices.find(v => /en-(GB|US)/i.test(v.lang) && /Daniel|Arthur|Ryan|George|Guy|Oliver|Alex|Fred|Google UK English Male|Google US English/i.test(v.name))
    ?? voices.find(v => /en-(GB|US)/i.test(v.lang) && /Male/i.test(v.name))
    ?? voices.find(v => /en-(GB|US)/i.test(v.lang))
    ?? voices.find(v => v.lang.startsWith('en'))
    ?? voices[0]
  );
}

function speakBrowserFallback(text: string, mood: NarratorMood, opts: { rate?: number; pitch?: number; superseded?: () => boolean }) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  const utter = () => {
    if (opts.superseded?.()) return;
    try {
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const voice = chooseMaleFallbackVoice();
      if (voice) u.voice = voice;
      u.rate = (opts.rate ?? (mood === 'countdown' ? 1.12 : 1.0)) * voiceSpeed;
      u.pitch = opts.pitch ?? (mood === 'countdown' ? 1.0 : 0.92);
      u.volume = 0.95 * voiceVolume;
      u.onstart = () => setTonySpeaking(true);
      u.onend = u.onerror = () => setTonySpeaking(false);
      synth.speak(u);
    } catch { /* speechSynthesis optional */ }
  };
  // Chrome hands back an empty voice list until voiceschanged fires — speaking
  // before that lands the OS default (often a female voice), which is why Tony
  // occasionally "doesn't sound right". Wait briefly for the real list once.
  if (!synth.getVoices().length) {
    let fired = false;
    const once = () => { if (!fired) { fired = true; synth.removeEventListener('voiceschanged', once); utter(); } };
    synth.addEventListener('voiceschanged', once);
    window.setTimeout(once, 900);
    return;
  }
  utter();
}

// Bursts (results, awards, vote reveals) can fire many lines at once — ElevenLabs
// free-plan concurrency is low, so at most 2 fetches run in parallel and the rest
// queue. Same-line prefetch+speak races share ONE request via `inflight`.
let ttsInFlight = 0;
const ttsWaiters: (() => void)[] = [];
async function ttsSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (ttsInFlight >= 2) await new Promise<void>(r => ttsWaiters.push(r));
  ttsInFlight++;
  try { return await fn(); }
  finally { ttsInFlight--; ttsWaiters.shift()?.(); }
}
const inflight = new Map<string, Promise<string | null>>();

/* --- Persistent clip cache (IndexedDB) ---
 * Every fetched line is kept on disk so a replay — even after a reload or
 * restart — never costs another ElevenLabs call or a network round-trip.
 * Keyed by the server's X-UQ-Key (voice + voice-settings + text hash), so a
 * voice change regenerates cleanly instead of serving a stale voice. */
const IDB_NAME = 'uq-tony-clips';
const IDB_MAX = 400;
let idbPromise: Promise<IDBDatabase | null> | null = null;
function idb(): Promise<IDBDatabase | null> {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise(resolve => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('clips');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return idbPromise;
}
async function idbGet(key: string): Promise<Blob | null> {
  const db = await idb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const r = db.transaction('clips', 'readonly').objectStore('clips').get(key);
      r.onsuccess = () => resolve(r.result instanceof Blob ? r.result : null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function idbPut(key: string, blob: Blob): Promise<void> {
  const db = await idb();
  if (!db) return;
  try {
    const store = db.transaction('clips', 'readwrite').objectStore('clips');
    store.put(blob, key);
    const count = store.count();
    count.onsuccess = () => {
      if (count.result > IDB_MAX) {
        const cur = store.openKeyCursor();
        let drop = count.result - IDB_MAX;
        cur.onsuccess = () => {
          if (cur.result && drop-- > 0) {
            store.delete(cur.result.key);
            cur.result.continue();
          }
        };
      }
    };
  } catch { /* cache optional */ }
}
/** text → server hash once seen (X-UQ-Key), so IDB keys track voice changes */
const serverKeys = new Map<string, string>();

async function fetchElevenLabsAudio(text: string): Promise<string | null> {
  const key = text.trim().replace(/\s+/g, ' ');
  const cached = blobCache.get(key);
  if (cached) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;
  if (Date.now() < elevenLabsUnavailableUntil) return null;

  const p = ttsSlot(async () => {
    try {
      const diskKey = serverKeys.get(key) ?? `t:${key}`;
      const disk = await idbGet(diskKey);
      if (disk) {
        const url = URL.createObjectURL(disk);
        blobCache.set(key, url);
        return url;
      }
      // Two attempts: results/awards bursts can hit transient 429s, and the
      // browser-voice fallback is jarring mid-show.
      let res: Response | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch('/api/stage/narrator-tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: key }),
        });
        if (res.ok || res.status === 503) break;
        if (attempt === 0) await new Promise(ok => setTimeout(ok, 800));
      }
      if (!res) return null;
      const keyset = res.headers.get('x-uq-keyset');
      if (keyset === '0') keylessMode = true;
      else if (keyset === '1') keylessMode = false;
      if (res.status === 503) {
        // No key — the same route also serves bundled "Player N" clips, so keep
        // asking rather than backing off (it's a cheap local file check).
        return null;
      }
      if (!res.ok) {
        console.warn('[Tony] ElevenLabs TTS failed (%s) — browser voice for this line', res.status);
        elevenLabsUnavailableUntil = Date.now() + 15_000;
        return null;
      }
      const blob = await res.blob();
      if (blob.size < 200) return null;
      const serverKey = res.headers.get('x-uq-key');
      if (serverKey) serverKeys.set(key, serverKey);
      void idbPut(serverKey ?? `t:${key}`, blob);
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
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function clearNarratorCache() {
  elevenLabsUnavailableUntil = 0;
  for (const url of blobCache.values()) URL.revokeObjectURL(url);
  blobCache.clear();
  serverKeys.clear();
  void idb().then(db => {
    if (!db) return;
    try { db.transaction('clips', 'readwrite').objectStore('clips').clear(); } catch { /* ignore */ }
  });
}

export function speakTony(
  text: string,
  mood: NarratorMood = 'hype',
  opts: {
    interrupt?: boolean;
    /** Speak even if another TV window has the voice (for lines only triggered in this window) */
    here?: boolean;
    rate?: number;
    pitch?: number;
  } = {},
) {
  if (!text.trim()) return;
  if (songActiveFlag) return; // never talk over a song
  if (keylessMode) text = substituteNames(text);
  if (captionsOn) {
    const words = text.trim().split(/\s+/).length;
    emitCaption({ text: text.trim(), ms: Math.max(2500, (words * 380) / voiceSpeed + 1200) });
  }
  const owner = voiceOwner || !!opts.here;
  if (!enabled || !owner || voiceVolume <= 0) return;
  const seq = ++speakSeq;

  if (opts.interrupt !== false) {
    if (activeAudio) {
      fadeOutAudio(activeAudio);
      activeAudio = null;
    }
    setTonySpeaking(false);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
  }

  void fetchElevenLabsAudio(text).then(url => {
    if (!enabled || !owner || seq !== speakSeq) return;
    if (url) {
      const a = new Audio(url);
      a.volume = 0.96 * voiceVolume;
      a.playbackRate = voiceSpeed;
      activeAudio = a;
      a.onended = () => { if (activeAudio === a) activeAudio = null; setTonySpeaking(false); };
      a.play().then(() => setTonySpeaking(true)).catch(() => {
        if (seq === speakSeq) speakBrowserFallback(text, mood, { ...opts, superseded: () => seq !== speakSeq });
      });
    } else {
      speakBrowserFallback(keylessMode ? substituteNames(text) : text, mood, { ...opts, superseded: () => seq !== speakSeq });
    }
  });
}

/** Tony's voiceover for the opening intro video (/stage/intro.mp4), placed in the gaps between its sung vocals; times in seconds */
export const INTRO_VIDEO_LINES: { at: number; until: number; text: string; mood: NarratorMood }[] = [
  { at: 1, until: 6.5, text: "Ladies and gentlemen, welcome to UQ Stage! I'm Tony Treble, your host tonight!", mood: 'intro' },
  { at: 9.8, until: 16.8, text: 'Scan the code on the TV, pick a name, and your phone becomes your mic and your remote!', mood: 'intro' },
  { at: 23.3, until: 26, text: 'Or plug in the USB mics!', mood: 'intro' },
  { at: 29.3, until: 32.3, text: 'Solos, duets, duels and party games!', mood: 'hype' },
  { at: 47.4, until: 54.5, text: "Nail the golden notes for double points, and watch out for surprises! Let's pick a game mode!", mood: 'cheer' },
];

export const TONY_QUIPS = {
  lobbyWelcome: () => pickFresh('lobbyWelcome', [
    "Welcome to UQ Stage! I'm Tony Treble. Scan the QR code and warm up those vocal cords!",
    "Tony Treble here! Grab your phones, scan the screen, and let's see who actually knows the words.",
    "Lights up, mics hot! Scan in on your phone — no shower-singing excuses tonight!",
    "Good evening, future chart-toppers! I'm Tony Treble — scan the QR code and claim your spotlight!",
    "Welcome back to the main stage! Phones out, drinks down, and let's find out who's got the golden pipes.",
    "It's showtime! Scan the room code on your phone — I promise to only judge your high notes a little bit.",
    "Live from your living room, it's UQ Stage! Scan in now before the good avatars get taken!",
    "Clear your throats and silence the critics — Tony Treble is in the booth! Scan that QR code to join!",
  ]),

  lobbyIdle: (count: number) => count === 0
    ? pickFresh('lobbyIdle0', [
        "Hello? Anyone out there? Even my microphone is getting lonely. Scan that QR code!",
        "Still waiting on singer number one! Don't be shy — auto-tune is strictly forbidden anyway.",
        "I've got all night, folks, though my agent says we should probably get a player in here soon.",
        "Testing, testing, one two! Is everyone still arguing over who goes first? Scan in!",
        "The spotlight is burning electricity here, people! Somebody scan the QR code and break the ice!",
      ])
    : pickFresh('lobbyIdleN', [
        `${count} brave soul${count === 1 ? '' : 's'} in the lobby! Anyone else joining before we drop the beat?`,
        "Tap Ready on your phone when you're brave enough — or just keep pretending to tie your shoes.",
        "Tick-tock, superstars! Hit Start when the whole crew is locked in.",
        "Ooh, the tension is building! Somebody hit Start before everyone loses their nerve!",
        "My pitch meter is warmed up and hungry — tap Ready when you want to kick off the show!",
      ]),

  playerReady: (name: string) => pickFresh('playerReady', [
    `${name} is locked in and ready to go!`,
    `${name} just hit Ready — confidence detected!`,
    `${name} is warmed up and waiting for the spotlight!`,
    `Ready check: ${name} says bring it on!`,
    `${name} is in! Who's next?`,
    `That's ${name}, officially ready to make some noise!`,
    `${name} tapped Ready — the competition should be worried.`,
    `${name} is good to go! Any more brave souls?`,
  ]),


  songIntro: (title: string, artist: string, names: string[], isVersus: boolean, isDuet: boolean) => {
    const who = names.length >= 2 ? `${names[0]} and ${names[1]}` : (names[0] || 'our next star');
    if (isVersus && names.length >= 2) {
      return pickFresh('songIntroVersus', [
        `Head-to-head showdown! ${names[0]} versus ${names[1]} on "${title}"!`,
        `Gloves off! ${names[0]} takes on ${names[1]} — "${title}" by ${artist}!`,
        `Two mics, one crown! ${names[0]} versus ${names[1]} on "${title}"!`,
        `Battle stations! ${names[0]} and ${names[1]}, let's settle this with "${title}"!`,
        `Spotlight split in two! ${names[0]} versus ${names[1]} — show no mercy!`,
      ]);
    }
    if (isDuet && names.length >= 2) {
      return pickFresh('songIntroDuet', [
        `Duet time! ${who}, harmonize on "${title}" by ${artist}!`,
        `Watch your cues, ${who} — "${title}" is coming right up!`,
        `Two voices, one stage! ${who} taking on "${title}"!`,
        `Dynamic duo alert! ${who} are up with "${title}" by ${artist}!`,
      ]);
    }
    return pickFresh('songIntroSolo', [
      `Make some noise for ${who} — singing "${title}" by ${artist}!`,
      `Spotlight on ${who}! Here comes "${title}"!`,
      `Step up to the mic, ${who} — it's time for "${title}" by ${artist}!`,
      `Take a deep breath, ${who}! "${title}" is all yours!`,
      `Give it up for ${who}, about to own "${title}"!`,
      `Big energy for ${who} on "${title}" by ${artist}!`,
    ]);
  },

  narratorPick: (title: string, artist: string) => pickFresh('narratorPick', [
    `Can't decide? Leave it to Tony Treble! You're singing "${title}" by ${artist}!`,
    `Executive producer's choice! Step up for "${title}" by ${artist}. No backing out now!`,
    `I spun the totally-real golden wheel and landed on "${title}" by ${artist}!`,
    `Trust the host! Tonight's mystery banger is "${title}" by ${artist}!`,
    `Plot twist! I'm throwing "${title}" by ${artist} onto the deck — good luck!`,
    `Fate has spoken, and fate wants "${title}" by ${artist}!`,
  ]),

  countdown: (n: number) => {
    if (n === 3) return 'Three!';
    if (n === 2) return 'Two!';
    if (n === 1) return 'One!';
    return 'Sing it!';
  },

  results: (
    topName: string,
    score: number,
    isDuetOrDuel: boolean,
    runnerUp?: string,
    stats?: { maxStreak?: number; goldenScore?: number; accuracy?: number; runnerUpScore?: number; finalSong?: boolean },
  ) => {
    if (stats?.finalSong) {
      return pickFresh('resultsFinal', [
        `And that's the last song of the night! ${topName} closes the show on ${score.toLocaleString()} points — give it up!`,
        `The final curtain! ${topName} ends the night with ${score.toLocaleString()} points — what a way to go out!`,
        `That's all, folks! ${topName} takes the finale with ${score.toLocaleString()} points — thanks for an incredible night!`,
      ]);
    }
    const maxStreak = stats?.maxStreak ?? 0;
    const goldenScore = stats?.goldenScore ?? 0;
    const accuracy = stats?.accuracy ?? 0;
    const margin = isDuetOrDuel && runnerUp && stats?.runnerUpScore != null ? score - stats.runnerUpScore : null;

    // Special standout moments: photo finish, huge streak, golden note master, or laser accuracy!
    if (margin != null && margin > 0 && margin <= 450) {
      return pickFresh('resultsClose', [
        `Photo finish! ${topName} edges out ${runnerUp} by just ${margin.toLocaleString()} points! What a battle!`,
        `Whoa, razor-thin margin! ${topName} steals it from ${runnerUp} by ${margin.toLocaleString()} points!`,
        `Down to the final syllable! ${topName} takes it over ${runnerUp} with ${score.toLocaleString()} points!`,
      ]);
    }
    if (maxStreak >= 6) {
      return pickFresh('resultsStreak', [
        `A ${maxStreak}-line unbroken streak from ${topName}?! ${score.toLocaleString()} points — somebody check if the mic is actually on fire!`,
        `Unstoppable! ${topName} locked in a massive ${maxStreak}-line streak for ${score.toLocaleString()} points!`,
        `Pure momentum! ${topName} rattled off ${maxStreak} straight killer lines and finished with ${score.toLocaleString()}!`,
      ]);
    }
    if (goldenScore >= 650) {
      return pickFresh('resultsGolden', [
        `Pure twenty-four-karat vocals! ${topName} cashed in ${goldenScore.toLocaleString()} golden bonus points on the way to ${score.toLocaleString()}!`,
        `Golden note magnet! ${topName} nailed the sparkle bars for ${score.toLocaleString()} total points!`,
        `Somebody hand ${topName} a gold record — ${goldenScore.toLocaleString()} bonus points on those golden lines!`,
      ]);
    }
    if (accuracy >= 92 && score >= 7500) {
      return pickFresh('resultsAcc', [
        `${accuracy} percent accuracy?! ${topName}, are you secretly the original artist? ${score.toLocaleString()} points!`,
        `Laser-guided pitch! ${topName} hit ${accuracy} percent accuracy for a massive ${score.toLocaleString()}!`,
      ]);
    }

    if (score >= 8500) {
      return pickFresh('resultsHigh', [
        `Whoa! ${topName} just dropped ${score.toLocaleString()} points! Somebody call a record label!`,
        `Standing ovation for ${topName}! ${score.toLocaleString()} points — even my pitch meter is blushing.`,
        isDuetOrDuel && runnerUp
          ? `${topName} takes the crown with ${score.toLocaleString()}! Better luck next chorus, ${runnerUp}!`
          : `Absolute vocal royalty! ${topName} crushed it with ${score.toLocaleString()}!`,
        `Unbelievable! ${score.toLocaleString()} points for ${topName}! Did you secretly rehearse this all week?`,
        `Drop the mic, ${topName}! ${score.toLocaleString()} points — pure headline-act energy!`,
        `Hall of Fame material! ${topName} just lit up the scoreboard with ${score.toLocaleString()}!`,
      ]);
    }
    if (score >= 6000) {
      return pickFresh('resultsMid', [
        `Solid set, ${topName}! ${score.toLocaleString()} points — definitely better than my cousin's wedding band.`,
        `Nice pipes, ${topName}! ${score.toLocaleString()} points and only a couple of jazz improvisations.`,
        `${topName} brings home ${score.toLocaleString()} points! Crowd approved!`,
        isDuetOrDuel && runnerUp
          ? `${topName} edges out ${runnerUp} with ${score.toLocaleString()} points! Close call!`
          : `Smooth work, ${topName}! ${score.toLocaleString()} points and plenty of style!`,
        `Respectable! ${score.toLocaleString()} for ${topName} — the crowd's definitely still on your side!`,
        `Good stuff, ${topName}! ${score.toLocaleString()} points — a few more gold notes and you're touring!`,
      ]);
    }
    if (score >= 3500) {
      return pickFresh('resultsLow', [
        `${score.toLocaleString()} points for ${topName}! Look, confidence is ninety percent of karaoke, and you nailed that part.`,
        `Hey ${topName}, ${score.toLocaleString()} points! Pitch is just a suggestion anyway, right?`,
        `A brave ${score.toLocaleString()} from ${topName}! Next song, turn the passion up to eleven!`,
        `${score.toLocaleString()} points, ${topName}! Let's call that a bold acoustic remix!`,
        `You survived with ${score.toLocaleString()} points, ${topName}! Extra credit for committing to the high notes!`,
      ]);
    }
    return pickFresh('resultsTiny', [
      `${score.toLocaleString()} points, ${topName}! Don't worry — the neighbors definitely heard the enthusiasm.`,
      `Well ${topName}, ${score.toLocaleString()} points! On the bright side, nobody can accuse you of lip-syncing!`,
      `Bold creative reinterpretation by ${topName} for ${score.toLocaleString()} points! Encore?`,
      `${score.toLocaleString()} points for ${topName}! Hey, legends aren't built in a single verse!`,
      `A fearless ${score.toLocaleString()} from ${topName}! The pitch bars were clearly intimidated.`,
    ]);
  },

  miniGameHub: () => pickFresh('miniGameHub', [
    "Welcome to Party Mini-Games! Pick Trivia Blitz, Hot Potato Pass the Mic, or Blind Bars!",
    "Time to shake things up! Choose a mini-game or spin the wheel and let chaos decide!",
    "Regular karaoke too easy? Let's test your trivia brains, reflexes, and pitch memory!",
    "Bonus round energy! Pick a party twist and let's see who thrives under pressure!",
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

  triviaChampion: (name: string, score: number) => pickFresh('triviaChamp', [
    `Bow down to ${name}, your Music Trivia Champion with ${score.toLocaleString()} points!`,
    `${name} takes the Trivia crown with ${score.toLocaleString()} points! Certified human jukebox!`,
    `Unstoppable! ${name} dominates Trivia Blitz with ${score.toLocaleString()} points!`,
  ]),

  triviaPrompt: (kind: string, prompt: string, num: number) => {
    if (kind === 'video') {
      return pickFresh('triviaVideo', [
        `Question ${num}: Silent Music Video! Eyes on the screen — who's music video is this?`,
        `Round ${num}, audio muted! Watch the video clip and tell me who's rocking the screen!`,
      ]);
    }
    if (kind === 'spotle') {
      return pickFresh('triviaSpotle', [
        `Question ${num}: What Artist Am I! Watch the clues drop and guess the mystery artist!`,
        `Spotle showdown! Check out these artist clues and lock in your guess!`,
      ]);
    }
    if (kind === 'truefalse') {
      return `Question ${num}! ${prompt}`;
    }
    if (kind === 'cover') {
      return pickFresh('triviaCover', [
        `Question ${num}: Album Art Guess! Look closely at that cover — who performs this track?`,
        `Zooming in on the album art for Question ${num}! Who owns this record?`,
      ]);
    }
    if (kind === 'audio') {
      return pickFresh('triviaAudio', [
        `Question ${num}: Ears up! Name this track from the audio clip!`,
        `Listen closely for Question ${num}! Fastest buzz-in wins the big points!`,
      ]);
    }
    return `Question ${num}! ${prompt}`;
  },

  triviaCloseMissSing: (answer: string) => pickFresh('triviaCloseMissSing', [
    `Ooh, so close and yet so far! Hit the tape! Laaa-la-la-laaa, you almost had it! The answer was ${answer}!`,
    `Cue the dramatic music! Ohhh-woah-ohhh, close only counts in horseshoes, baby! It was ${answer}!`,
    `Roll the clip! Daaa-da-da-daaa, swing and a miss! Almost nailed ${answer}!`,
  ]),

  hitlistIntro: (collectionName: string, teamCount: number) => pickFresh('hitlistIntro', [
    `Welcome to The Hit List! ${teamCount > 1 ? `${teamCount} sides go head to head over ${collectionName}` : `Time to raid ${collectionName}`} — five-second teasers, buzzers, intros and a chart rundown. Good luck!`,
    `It's The Hit List, live from ${collectionName}! Buzz fast, type faster, and may the best ears win!`,
    `The Hit List is on! Every clip comes from ${collectionName} — fingers on those buzzers, teams!`,
  ]),
  hitlistRound: (kind: string, n: number) => kind === 'five' ? pickFresh('hlFive', [
    `Round ${n}: Five-Second Challenge! All you get is five seconds — type the song and the artist!`,
    `Five seconds only for round ${n}! Blink and you'll miss it — get typing!`,
  ]) : kind === 'buzzer' ? pickFresh('hlBuzzer', [
    `Round ${n}: Buzzer Round! First to buzz names the tune — wrong answers get locked out!`,
    `Buzzer round, number ${n}! Hit your phone the second you know it!`,
  ]) : kind === 'intros' ? pickFresh('hlIntros', [
    `Round ${n}: Intro Round! Name it from the intro alone — the whole clip is just the opening!`,
    `Intro round! No hooks, no chorus — just the first bars. Who knows it?`,
  ]) : kind === 'sing' ? pickFresh('hlSing', [
    `Round ${n}: Sing It Back! Listen close — then every team sings the section back. Best voice takes the bonus!`,
    `Sing It Back for round ${n}! Hear the clip, then grab your mics — the best rendition wins bonus points!`,
  ]) : pickFresh('hlChart', [
    `Round ${n}: Chart Rundown! Rapid-fire clips, points dropping fast — type the song and artist!`,
    `Chart Rundown time! Ten rapid hits — lock in before the points drain away!`,
  ]),
  hitlistBuzz: (teamName: string) => pickFresh('hitlistBuzz', [
    `${teamName} buzzes in! Ten seconds — make it count!`,
    `${teamName} hits the buzzer first! Song and artist, quick!`,
    `Buzz! ${teamName} is on the clock — think fast!`,
  ]),
  hitlistSingNow: () => pickFresh('hlSingNow', [
    `Mics up — SING IT BACK! The TV is scoring every note!`,
    `Now sing it back! Louder! The scoreboard is listening!`,
    `Everybody sing — pitch perfect earns the big bonus!`,
  ]),
  hitlistReveal: (hits: number, teamCount: number) => hits === 0 ? pickFresh('hlRevNone', [
    `Nobody got that one! Ouch — The Hit List strikes back!`,
    `Blank boards all around! That one got away from everybody!`,
    `Zero for ${teamCount}! The clip wins this round!`,
  ]) : hits >= teamCount ? pickFresh('hlRevAll', [
    `Every team called it! Golden ears across the board!`,
    `Clean sweep — everybody knew that one! Points for the house!`,
    `${teamCount} for ${teamCount}! Nobody misses a beat tonight!`,
  ]) : pickFresh('hlRevSome', [
    `${hits} of ${teamCount} teams got that one — that split the room!`,
    `${hits} out of ${teamCount} called it! The rest are still humming!`,
    `Points for ${hits === 1 ? 'one team' : `${hits} teams`} — the rest will want that one back!`,
  ]),
  hitlistDuel: (leadName: string, otherName: string) => pickFresh('hitlistDuel', [
    `Head to head! ${leadName} leads, so they go first — miss or skip and ${otherName} steals the floor!`,
    `It's a showdown! ${leadName} is up first — one slip and ${otherName} takes it!`,
  ]),
  hitlistSteal: (teamName: string) => pickFresh('hitlistSteal', [
    `That's a miss — the floor goes to ${teamName}! Steal those points!`,
    `No good! ${teamName}, it's yours — fresh window, make it count!`,
    `Turnover! ${teamName} takes control — this is their chance!`,
  ]),
  hitlistLockout: (teamName: string) => pickFresh('hitlistLockout', [
    `${teamName} is locked out! Wrong call — back in next clip!`,
    `Ouch — ${teamName} sits this one out! Ice those buzzer fingers!`,
    `${teamName} guessed wrong — locked out till the next round!`,
  ]),
  hitlistChampion: (teamName: string, score: number) => pickFresh('hitlistChamp', [
    `${teamName} conquers The Hit List with ${score.toLocaleString()} points! Absolute golden ears!`,
    `Your Hit List champions: ${teamName}, on ${score.toLocaleString()} points! Somebody buy them a trophy!`,
    `What a run! ${teamName} takes The Hit List — ${score.toLocaleString()} points of pure music genius!`,
  ]),

  passTheMic: (nextName: string) => pickFresh('passTheMic', [
    `Pass the mic! ${nextName}, you're up right now!`,
    `Hot potato! Hand it over — ${nextName}, take the spotlight!`,
    `Switch! ${nextName}, grab the mic and keep it rolling!`,
    `Tag team! ${nextName}, jump in and save the chorus!`,
    `Incoming! ${nextName}, it's all on you now!`,
  ]),

  blindBarsOn: () => pickFresh('blindBarsOn', [
    "Blind Bars activated! Pitch guides off — trust your ears for bonus points!",
    "Lights out on the pitch bars! Sing from memory for extra points!",
    "No training wheels! Pitch bars are gone — show us what you've got!",
  ]),

  blindBarsOff: () => pickFresh('blindBarsOff', [
    "Pitch bars are back! How did your ears hold up?",
    "Guides restored! Nice survival!",
    "Lights back on! Not bad at all!",
  ]),

  queueUpNext: (title: string, artist: string, singer?: string) => pickFresh('queueUpNext', [
    singer
      ? `Coming up next from the queue: "${title}" by ${artist}, requested by ${singer}! Grab your mics!`
      : `Coming up next from the queue: "${title}" by ${artist}! Step right up!`,
    singer
      ? `${singer}, you're on deck! Get ready for "${title}" by ${artist}!`
      : `Next in the queue: "${title}" by ${artist} — clear those throats!`,
    singer
      ? `Don't go anywhere! ${singer} queued up "${title}" by ${artist}, starting in just a moment!`
      : `Keep the party rolling! "${title}" by ${artist} is up next!`,
    singer
      ? `Spotlight warming up for ${singer} — "${title}" by ${artist} is about to drop!`
      : `Queue check! "${title}" by ${artist} is rolling onto the stage next!`,
    singer
      ? `Hope you're stretched and hydrated, ${singer} — "${title}" by ${artist} is next!`
      : `Stretch those vocal cords — "${title}" by ${artist} is coming right up!`,
  ]),

  awardIntro: (totalSongs: number) => pickFresh('awardIntro', [
    `What a night! ${totalSongs} unforgettable song${totalSongs === 1 ? '' : 's'}, and now it's time for the UQ Stage Party Awards!`,
    `Roll out the red carpet! After ${totalSongs} track${totalSongs === 1 ? '' : 's'}, let's hand out tonight's golden trophies!`,
    `Envelope please! ${totalSongs} performance${totalSongs === 1 ? '' : 's'} later, here come your official UQ Stage Party Awards!`,
  ]),

  awardWinner: (title: string, winnerName: string, statLabel: string) => pickFresh(`award-${title}`, [
    `The award for ${title} goes to ${winnerName}, achieving ${statLabel}!`,
    `Make some noise for ${winnerName}, taking home ${title} at ${statLabel}!`,
    `And the trophy for ${title} belongs to ${winnerName}, achieving ${statLabel}!`,
  ]),

  audienceTwist: (kind: 'blind' | 'speedup' | 'hype', from: string) => {
    if (kind === 'blind') {
      return pickFresh('twistBlind', [
        `Plot twist! ${from} just triggered ten seconds of Blind Bars!`,
        `Oh, sneaky! ${from} killed the pitch guides for ten seconds!`,
      ]);
    }
    if (kind === 'speedup') {
      return pickFresh('twistSpeed', [
        `Turbo mode! ${from} cranked up the tempo for ten seconds — hold on tight!`,
        `Look out! ${from} hit the speed-up button! Hope you did your breathing exercises!`,
      ]);
    }
    return pickFresh('twistHype', [
      `${from} just dropped the confetti cannon! Feel that crowd energy!`,
      `Massive love from ${from} — the room is going wild!`,
    ]);
  },

  surprise: (kind: 'golden-rush' | 'lyrics-vanish' | 'blind' | 'speedup') => {
    if (kind === 'golden-rush') {
      return pickFresh('surpriseGold', [
        "Surprise! Golden Rush! Every note you nail for the next fifteen seconds pays out double party points!",
        "Ding ding ding! It's a Golden Rush — sing your heart out, the points are flowing!",
      ]);
    }
    if (kind === 'lyrics-vanish') {
      return pickFresh('surpriseLyrics', [
        "Uh oh, the lyrics just vanished! Sing it from memory!",
        "Who turned off the words? Eight seconds, no lyrics — good luck!",
      ]);
    }
    if (kind === 'blind') {
      return pickFresh('surpriseBlind', [
        "Surprise! I've hidden the pitch guides. Trust your ears!",
        "Lights out on the note lanes! Ten seconds of Blind Bars, courtesy of yours truly!",
      ]);
    }
    return pickFresh('surpriseSpeed', [
      "Surprise! Let's pick up the pace a little!",
      "Turbo button, pressed! Keep up if you can!",
    ]);
  },

  missionReveal: (name: string, text: string, done: boolean) => done
    ? pickFresh('missionDone', [
        `Secret mission revealed! ${name} was told to ${text.toLowerCase()} — and nailed it! Bonus points!`,
        `Psst — ${name} had a secret mission: ${text.toLowerCase()}. Mission accomplished!`,
      ])
    : pickFresh('missionFail', [
        `${name}'s secret mission was to ${text.toLowerCase()}. So close! Better luck next time.`,
        `Mission failed! ${name} was secretly trying to ${text.toLowerCase()}.`,
      ]),

  crowdHype: () => pickFresh('crowdHype', [
    `Listen to that crowd! The hype meter just maxed out!`,
    `The room is ON FIRE! Keep those reactions coming!`,
    `Crowd hype: one hundred percent! Singers, you heard them!`,
  ]),

  comeback: (name: string) => pickFresh('comeback', [
    `What a comeback! ${name} storms into the lead!`,
    `Hold on — ${name} just snatched first place!`,
    `${name} was down but not out. New leader!`,
  ]),

  photoFinish: (winner: string, runnerUp: string, gap: number) => pickFresh('photoFinish', [
    `Photo finish! ${winner} edges out ${runnerUp} by just ${gap} points!`,
    `Oof, ${runnerUp}, so close! ${winner} wins by a whisker — ${gap} points!`,
  ]),

  predictions: (names: string[], outcome: string) => {
    if (names.length === 0) {
      return pickFresh('predNone', [
        `Nobody in the crowd called ${outcome}! You lot need glasses.`,
        `Zero correct predictions — ${outcome} surprised everyone!`,
      ]);
    }
    const who = names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
    return pickFresh('predSome', [
      `The crowd called it: ${outcome}. Psychic powers confirmed for ${who}!`,
      `${who} saw it coming — ${outcome}!`,
    ]);
  },

  finishLyricBlank: () => pickFresh('finishLyric', [
    "Audio out! Finish the lyric from memory!",
    "Drop the backing track — do you actually know the words?",
    "No safety net! Sing the missing line!",
  ]),

  medleyStart: () => pickFresh('medleyStart', [
    "Medley Blitz! Four random choruses, thirty seconds each, rapid singer swaps — let's go!",
    "Buckle up for Medley Blitz! Four tracks back-to-back, thirty seconds a piece!",
  ]),

  medleyNext: (index: number, total: number, singer: string) => pickFresh('medleyNext', [
    `Track ${index} of ${total}! ${singer}, grab the mic right now!`,
    `Rapid swap! ${singer}, you're up for track ${index} of ${total}!`,
  ]),

  newRecord: (winnerName: string, score: number, prevHolder?: string) => prevHolder
    ? pickFresh('newRecordBeat', [
        `Stop the presses! ${winnerName} just shattered ${prevHolder}'s all-time Stage record with ${score.toLocaleString()} points!`,
        `New Stage record! ${winnerName} dethroned ${prevHolder} with a massive ${score.toLocaleString()}!`,
      ])
    : pickFresh('newRecordFresh', [
        `History made! ${winnerName} sets a brand new all-time Stage record with ${score.toLocaleString()} points!`,
        `Into the record books! ${winnerName} claims the song record at ${score.toLocaleString()}!`,
      ]),
};


/* ---------- UQ LIVE! game-show dialogue ----------
 * Keyed by server event kind. `v` carries the slots the server filled
 * (name, pts, label, acc, target, answer, friend…). Each kind keeps a pool
 * of prepared lines — pickFresh avoids repeats within a session. */
export type UqLiveVars = Record<string, string | number>;
export const TONY_LIVE_QUIPS: Record<string, (v: UqLiveVars) => string> = {
  welcome: () => pickFresh('uql-welcome', [
    "Welcome, everybody, to UQ LIVE! The lights are on, the microphones are ready, and tonight somebody becomes a legend!",
    "Good evening and welcome to UQ LIVE! I'm Tony Treble, and we have a spectacular show for you tonight!",
    "It's live, it's loud, it's UQ LIVE! Phones at the ready — tonight we crown a champion!",
  ]),
  podiums: () => pickFresh('uql-podiums', [
    "Let's meet tonight's contestants! Give it up for our brave performers!",
    "Here they are — the hopefuls, the dreamers, the slightly overconfident — tonight's contestants!",
    "Please put your hands together for tonight's lineup! Only one of them leaves a champion!",
  ]),
  'spin-armed': (v) => pickFresh('uql-spin', [
    `${v.name}, step right up! Let's see what fate has in store for you!`,
    `${v.name} to the wheel! Give it a good hard swipe — we want drama!`,
    `The wheel awaits, ${v.name}! Swipe up on your phone and let's go!`,
    `${v.name}, the wheel is yours! Fortune favours the bold — and the slightly lucky!`,
  ]),
  'landed-sing-off': (v) => pickFresh('uql-land-sing', [
    `SING-OFF! ${v.name}, the stage is yours — pick a song and make it count!`,
    `It's a SING-OFF! Time to find out if ${v.name} can actually sing!`,
  ]),
  'landed-duel': (v) => pickFresh('uql-land-duel', [
    `A DUEL! ${v.name} gets to pick a victim — I mean, an opponent!`,
    `DUEL on the wheel! ${v.name}, choose who you're taking down!`,
  ]),
  'landed-duet': (v) => pickFresh('uql-land-duet', [
    `DUET! ${v.name} needs a partner — choose wisely, it's worth double!`,
    `Two voices, one song! ${v.name}, pick your duet partner!`,
  ]),
  'landed-trivia': () => pickFresh('uql-land-trivia', [
    "TRIVIA! Everyone plays — phones out, brains in gear!",
    "It's trivia time! Every contestant answers — no lifelines, no mercy!",
  ]),
  'landed-minigame': () => pickFresh('uql-land-mini', [
    "MINI-GAME! Everybody's playing this one — get ready!",
    "The wheel demands a mini-game! All hands on deck!",
  ]),
  'landed-quickfire': () => pickFresh('uql-land-qf', [
    "QUICK FIRE! Phones become buzzers — fastest finger gets the points!",
    "QUICK FIRE round! When that question drops, hit your buzzer like it owes you money!",
  ]),
  'landed-double': (v) => pickFresh('uql-land-double', [
    `DOUBLE POINTS! Whatever ${v.name} wins next gets doubled — no pressure!`,
    `Ooh, DOUBLE POINTS for ${v.name}! The next challenge is worth twice as much!`,
  ]),
  'landed-bankrupt': (v) => pickFresh('uql-land-bankrupt', [
    "Ohhh! BANKRUPT! That's going to hurt! Back to the drawing board!",
    `BANKRUPT for ${v.name}! The wheel giveth, and the wheel taketh away!`,
    "BANKRUPT! I almost don't want to look… almost.",
  ]),
  'landed-steal': (v) => pickFresh('uql-land-steal', [
    `STEAL! Well, well, well… looks like somebody's getting robbed tonight! ${v.name}, pick your victim!`,
    `It's a STEAL! ${v.name} can take points straight off a rival — choose carefully!`,
  ]),
  'landed-tony': () => pickFresh('uql-land-tony', [
    "TONY'S CHOICE! That's me! Let me think of something suitably devious…",
    "My turn to pick! Oh, this is going to be fun…",
  ]),
  'landed-jackpot': () => pickFresh('uql-land-jackpot', [
    "STOP EVERYTHING! We've got a JACKPOT opportunity!",
    "JACKPOT on the wheel! Free points, courtesy of the show!",
  ]),
  'landed-mystery': () => pickFresh('uql-land-mystery', [
    "MYSTERY! Could be glory, could be disaster — let's find out!",
    "The MYSTERY segment! I genuinely don't know what's behind it. Thrilling!",
  ]),
  'steal-done': (v) => pickFresh('uql-steal-done', [
    `And ${v.name} walks away with ${v.pts} stolen points! Ruthless!`,
    `${v.pts} points, straight into ${v.name}'s pocket! Somebody call security!`,
  ]),
  'duel-win': (v) => pickFresh('uql-duel-win', [
    `${v.name} wins the duel! +${v.pts} points and bragging rights!`,
    `Victory for ${v.name}! The duel is settled — ${v.pts} points richer!`,
  ]),
  'sing-win': (v) => pickFresh('uql-sing-win', [
    `${v.name} takes the sing-off! +${v.pts} points!`,
    `What a performance! ${v.name} wins +${v.pts} points!`,
  ]),
  'trivia-win': (v) => pickFresh('uql-trivia-win', [
    `${v.name} dominated trivia! +${v.pts} bonus points for the biggest brain!`,
    `Trivia champion: ${v.name}! +${v.pts} bonus!`,
  ]),
  jackpot: (v) => pickFresh('uql-jackpot', [
    `JACKPOT! +${v.pts} points for ${v.name}, just like that!`,
    `The wheel showers ${v.name} with ${v.pts} jackpot points!`,
  ]),
  'mystery-bonus': (v) => pickFresh('uql-mystery-bonus', [
    `Mystery pays out! +${v.pts} for ${v.name}!`,
    `A lucky mystery! ${v.name} pockets ${v.pts} points!`,
  ]),
  'mystery-trap': (v) => pickFresh('uql-mystery-trap', [
    `Oh no — the mystery was a TRAP! ${v.name} loses ${v.lost} points!`,
    `It's a trap! ${v.name} drops ${v.lost} points! Ouch!`,
  ]),
  'quickfire-start': () => pickFresh('uql-qf-start', [
    "Fingers on buzzers, contestants! First to buzz gets the question!",
    "Here comes a quick-fire question — buzz fast, answer faster!",
  ]),
  buzz: (v) => pickFresh('uql-buzz', [
    `${v.name} buzzed first! The clock is ticking — answer!`,
    `${v.name} is quickest on the draw! Nine seconds to answer!`,
  ]),
  'answer-right': (v) => pickFresh('uql-right', [
    `Correct! ${v.name} nails it for +${v.pts} points!`,
    `Bang on! ${v.name} gets ${v.pts} points!`,
  ]),
  'answer-wrong': (v) => pickFresh('uql-wrong', [
    `Oh dear — the answer was ${v.answer}!`,
    `Wrong! It was ${v.answer}. Better luck next buzz!`,
  ]),
  'answer-timeout': (v) => pickFresh('uql-timeout', [
    `Too slow, ${v.name}! The answer was ${v.answer}!`,
    `Time's up! ${v.name} froze under the spotlight — it was ${v.answer}!`,
  ]),
  'lifeline-fifty': (v) => pickFresh('uql-fifty', [
    `${v.name} uses a lifeline — 50:50! Two wrong answers, be gone!`,
    `50:50 for ${v.name}! We've removed half the bad options!`,
  ]),
  'lifeline-audience': (v) => pickFresh('uql-audience', [
    `${v.name} asks the audience! Audience — vote NOW on your phones!`,
    `Ask the Audience! Help ${v.name} out — vote on your phones right now!`,
  ]),
  'lifeline-friend': (v) => pickFresh('uql-friend', [
    `${v.name} phones a friend — ${v.friend}, you've got ten seconds to save them!`,
    `Phone a Friend! ${v.friend}, it's all on you — ten seconds!`,
  ]),
  'audience-hint': (v) => pickFresh('uql-aud-hint', v.answer ? [
    `The audience reckons it's "${v.answer}". Trust the crowd? Your call!`,
    `Crowd verdict: "${v.answer}". Take it or leave it!`,
  ] : [
    "The audience stayed silent… you're on your own, I'm afraid!",
  ]),
  'finale-intro': (v) => pickFresh('uql-finale', [
    `This is it! ${v.name} leads the board — it's time to SING FOR THE JACKPOT!`,
    `One player stands between glory and the jackpot — ${v.name}! It's time!`,
  ]),
  'finale-target': (v) => pickFresh('uql-target', [
    `The crowd has spoken! ${v.name} needs ${v.acc} percent accuracy for ${v.pts} points!`,
    `${v.acc} percent — that's the bar! Hit it and ${v.name} takes home ${v.pts} points!`,
  ]),
  'jackpot-won': (v) => pickFresh('uql-jackpot-won', [
    `THEY DID IT! ${v.name} hit ${v.acc} percent — JACKPOT! ${v.pts} points!`,
    `JACKPOT! ${v.name} is on fire tonight — ${v.pts} points!`,
  ]),
  'jackpot-missed': (v) => pickFresh('uql-jackpot-missed', [
    `So close! ${v.acc} percent against ${v.target} needed — the jackpot slips away!`,
    `Oh, the agony! ${v.acc} percent — just short of the ${v.target} percent target!`,
  ]),
  champion: (v) => pickFresh('uql-champion', [
    `Make some noise! ${v.name} is our UQ LIVE champion with ${v.pts} points!`,
    `Ladies and gentlemen — your UQ LIVE champion, ${v.name}! What a show!`,
  ]),
  'fallback-sing': () => pickFresh('uql-fallback', [
    "Change of plan! We're doing a sing-off instead — much more fun anyway!",
    "Technical wobble — so we're doing it the old-fashioned way: SING-OFF!",
  ]),
};

/** Pick the Tony line for a show event; falls back to the ticker's own text. */
export function uqLiveTonyLine(kind: string | undefined, vars: UqLiveVars | undefined, fallback: string): string {
  const gen = kind ? TONY_LIVE_QUIPS[kind] : undefined;
  return gen ? gen(vars ?? {}) : fallback;
}
