/**
 * stageQuests — the engine behind StagePhone's quest bar: pitch challenges,
 * hidden "secret missions", XP + levels, and cosmetic unlocks (avatar flair,
 * profile titles, share-card backgrounds).
 *
 * Everything here is pure + localStorage-persisted so it can be unit-tested
 * without React. Progress is keyed on the phone's stable `uq-stage-key`
 * seat id (guest names collide — two people can both be "Ben"), while the
 * host career stays the source of truth for the classic avatar frames.
 */

/* ------------------------------- types -------------------------------- */

export type QuestKind = 'challenge' | 'secret';

export interface QuestDef {
  id: string;
  kind: QuestKind;
  title: string;
  /** secrets show this instead of the title until completed */
  hint?: string;
  /** numeric goal for the progress meter (1 = binary) */
  goal: number;
  /** XP granted when claimed */
  xp: number;
  /** unlock id granted on claim (see UNLOCKS) */
  unlock?: string;
}

export interface Quest extends QuestDef {
  progress: number;
  /** goal reached — the dot on the bar means one of these is claimable */
  done?: boolean;
  /** reward collected */
  claimed?: boolean;
}

export type UnlockKind = 'flair' | 'title' | 'background';

export interface UnlockDef {
  id: string;
  kind: UnlockKind;
  name: string;
  /** emoji preview (flair overlays the avatar corner, titles sit by the name) */
  emoji?: string;
  /** bootstrap-icon class for the unlock grid / "unlocks X" hints */
  icon?: string;
  /** how it's earned — level-gated or quest-claim */
  req: { level?: number; quest?: string; text: string };
}

/** Minimal shape of a StageResultEntry the evaluator needs — kept loose so
 *  tests can feed plain objects. */
export interface ResultLike {
  playerId?: string;
  name?: string;
  total: number;
  accuracy: number;      // 0..1
  maxStreak: number;
  goldenScore: number;
  bonus?: number;
  mission?: { done?: boolean } | null;
  worstLines?: { startS: number; endS: number }[];
}

/** Per-song facts the phone collects from live telemetry + the library —
 *  everything evaluateResults needs that isn't on the results entry. */
export interface QuestCtx {
  /** golden phrase hits this song (rising edges of scores[].golden) */
  goldenHits?: number;
  /** blind bars were on at some point this song */
  blindOn?: boolean;
  /** highest midi the singer actually hit this song */
  peakHitMidi?: number | null;
  /** their established comfortable high note (prior songs) — stretch bar */
  usualHiMidi?: number | null;
  /** results.mode ('battle' etc.) */
  mode?: string;
  /** results.finishedAt (epoch ms) — for the midnight secret */
  finishedAt?: number;
  /** decade of the finished song (e.g. 1990), if known from the library */
  songDecade?: number | null;
  /** length of the finished song — for the comeback split */
  songDurationS?: number | null;
  /** all result entries (margin checks) + my playerId */
  entries?: ResultLike[];
  meId?: string;
  /** duet partner ids for this song (mode 'duets', other singers) */
  partners?: string[];
}

/* ------------------------------ catalogue ----------------------------- */

export const CHALLENGES: QuestDef[] = [
  { id: 'golden5', kind: 'challenge', title: 'Midas touch — nail 5 golden notes in one song', goal: 5, xp: 120, unlock: 'title-golden-throat' },
  { id: 'streak10', kind: 'challenge', title: 'On fire — reach a 10× streak', goal: 10, xp: 60 },
  { id: 'streak20', kind: 'challenge', title: 'Legendary — reach a 20× streak', goal: 20, xp: 150, unlock: 'title-streak-legend' },
  { id: 'perfect90', kind: 'challenge', title: 'Pitch perfect — finish a song at 90%+ accuracy', goal: 90, xp: 100, unlock: 'title-pitch-perfect' },
  { id: 'blind70', kind: 'challenge', title: 'Trust your ears — sing with Blind Bars on and keep 70%+', goal: 1, xp: 100, unlock: 'acc-sunnies' },
  { id: 'comeback', kind: 'challenge', title: 'Comeback kid — nail the second half after a shaky first', goal: 1, xp: 80, unlock: 'acc-headphones' },
  { id: 'stretch', kind: 'challenge', title: 'Stretch — hit a note way above your usual range', goal: 1, xp: 80, unlock: 'bg-aurora' },
  { id: 'decades3', kind: 'challenge', title: 'Time traveler — sing songs from 3 different decades tonight', goal: 3, xp: 90, unlock: 'bg-sunset' },
];

export const SECRETS: QuestDef[] = [
  { id: 'midnight', kind: 'secret', title: 'Midnight set — finish a song past midnight', hint: 'Some quests only exist after dark…', goal: 1, xp: 150, unlock: 'title-night-owl' },
  { id: 'duet3', kind: 'secret', title: 'Social butterfly — duet with 3 different partners tonight', hint: 'Sharing is caring.', goal: 3, xp: 120 },
  { id: 'photo-finish', kind: 'secret', title: 'Photo finish — win a battle by under 100 points', hint: 'Sometimes victory is a hair’s breadth.', goal: 1, xp: 150, unlock: 'title-photo-finish' },
];

export const QUEST_DEFS: QuestDef[] = [...CHALLENGES, ...SECRETS];
const DEF_BY_ID = new Map(QUEST_DEFS.map(d => [d.id, d]));

export const UNLOCKS: UnlockDef[] = [
  // avatar flair — rides the existing avatarFrame field to the TV
  { id: 'acc-headphones', kind: 'flair', name: 'Studio headphones', emoji: '🎧', icon: 'bi-headphones', req: { quest: 'comeback', text: 'Complete “Comeback kid”' } },
  { id: 'acc-sunnies', kind: 'flair', name: 'Stage sunnies', emoji: '🕶️', icon: 'bi-sunglasses', req: { quest: 'blind70', text: 'Complete “Trust your ears”' } },
  { id: 'acc-crown', kind: 'flair', name: 'Royal crown', emoji: '👑', icon: 'bi-gem', req: { level: 7, text: 'Reach level 7' } },
  { id: 'acc-halo', kind: 'flair', name: 'Golden halo', emoji: '😇', icon: 'bi-brightness-high', req: { level: 12, text: 'Reach level 12' } },
  // profile titles — shown on the phone profile + share card
  { id: 'title-pitch-perfect', kind: 'title', name: 'Pitch Perfect', emoji: '🎯', icon: 'bi-bullseye', req: { quest: 'perfect90', text: 'Complete “Pitch perfect”' } },
  { id: 'title-streak-legend', kind: 'title', name: 'Streak Legend', emoji: '🔥', icon: 'bi-fire', req: { quest: 'streak20', text: 'Complete “Legendary”' } },
  { id: 'title-golden-throat', kind: 'title', name: 'Golden Throat', emoji: '✨', icon: 'bi-stars', req: { quest: 'golden5', text: 'Complete “Midas touch”' } },
  { id: 'title-night-owl', kind: 'title', name: 'Night Owl', emoji: '🦉', icon: 'bi-moon-stars', req: { quest: 'midnight', text: 'Secret mission' } },
  { id: 'title-photo-finish', kind: 'title', name: 'Photo Finish', emoji: '🏁', icon: 'bi-flag-fill', req: { quest: 'photo-finish', text: 'Secret mission' } },
  { id: 'title-veteran', kind: 'title', name: 'Stage Veteran', emoji: '🎤', icon: 'bi-mic-fill', req: { level: 5, text: 'Reach level 5' } },
  // share-card backgrounds
  { id: 'bg-aurora', kind: 'background', name: 'Aurora', emoji: '🌌', icon: 'bi-stars', req: { quest: 'stretch', text: 'Complete “Stretch”' } },
  { id: 'bg-sunset', kind: 'background', name: 'Sunset', emoji: '🌇', icon: 'bi-sunset-fill', req: { quest: 'decades3', text: 'Complete “Time traveler”' } },
  { id: 'bg-midnight', kind: 'background', name: 'Midnight', emoji: '🌃', icon: 'bi-moon-fill', req: { level: 5, text: 'Reach level 5' } },
  { id: 'bg-gold', kind: 'background', name: 'Gold rush', emoji: '🏆', icon: 'bi-trophy-fill', req: { level: 10, text: 'Reach level 10' } },
];

/* ------------------------------- levels ------------------------------- */

/** XP to climb from `level` → level+1 — grows ~linearly so early nights feel
 *  generous and later levels still take a few songs. */
export function xpForLevel(level: number): number {
  return 100 + Math.max(0, level - 1) * 60;
}

export function levelFor(xp: number): { level: number; into: number; next: number; pct: number } {
  let level = 1;
  let rest = Math.max(0, Math.floor(xp));
  while (rest >= xpForLevel(level)) { rest -= xpForLevel(level); level++; }
  const next = xpForLevel(level);
  return { level, into: rest, next, pct: Math.min(100, Math.round((rest / next) * 100)) };
}

/* -------------------------------- store ------------------------------- */

export interface QuestStore {
  xp: number;
  quests: Record<string, { progress: number; done?: boolean; claimed?: boolean }>;
  /** claimed unlock ids (non-frame cosmetics — frames come from the career) */
  claimedUnlocks: string[];
  equipped: { flair?: string; title?: string; background?: string };
  /** tonight's accumulators — reset when the calendar day rolls over */
  session: { date: string; decades: number[]; partners: string[]; songs: number };
  /** recent XP gains for the Level tab, newest first, capped */
  gains: { at: number; xp: number; why: string }[];
  /** usual comfortable high note — stretched peaks are judged against this */
  usualHiMidi: number | null;
}

const STORE_KEY = 'uq-stage-quest-v1';
const GAINS_MAX = 20;

function emptyStore(): QuestStore {
  return {
    xp: 0,
    quests: {},
    claimedUnlocks: [],
    equipped: {},
    session: { date: '', decades: [], partners: [], songs: 0 },
    gains: [],
    usualHiMidi: null,
  };
}

function seatKey(): string {
  try { return localStorage.getItem('uq-stage-key') || 'guest'; } catch { return 'guest'; }
}

export function loadQuestState(): QuestStore {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, QuestStore>;
    const s = all[seatKey()];
    if (!s || typeof s !== 'object') return emptyStore();
    return { ...emptyStore(), ...s, session: { ...emptyStore().session, ...s.session }, equipped: { ...s.equipped } };
  } catch { return emptyStore(); }
}

export function saveQuestState(s: QuestStore): void {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, QuestStore>;
    all[seatKey()] = s;
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch { /* quota */ }
}

/* ------------------------------ evaluation ---------------------------- */

function todayStr(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Rolls tonight's accumulators over when the date changes. */
export function rollSession(s: QuestStore, now = Date.now()): QuestStore {
  const today = todayStr(now);
  if (s.session.date === today) return s;
  return { ...s, session: { date: today, decades: [], partners: [], songs: 0 } };
}

/**
 * Evaluate quests against a finished song's result entry — the spec's
 * `evaluateChallenges(entry, history, quests)` shape with the extra ctx the
 * phone collects during singing. Pure: returns a NEW quests array.
 */
export function evaluateChallenges(
  entry: ResultLike,
  history: ResultLike[],
  quests: Quest[],
  ctx: QuestCtx = {},
  sessionDecades: number[] = [],
  sessionPartners: string[] = [],
): Quest[] {
  void history; // reserved for cross-song quests
  const accPct = Math.round((entry.accuracy ?? 0) * 100);
  return quests.map(q => {
    if (q.done && q.claimed) return q; // fully finished — nothing re-scores
    let progress = q.progress;
    let done = q.done;
    switch (q.id) {
      case 'golden5':
        progress = Math.max(progress, ctx.goldenHits ?? 0);
        done = done || progress >= q.goal;
        break;
      case 'streak10':
      case 'streak20':
        progress = Math.max(progress, entry.maxStreak ?? 0);
        done = done || progress >= q.goal;
        break;
      case 'perfect90':
        progress = Math.max(progress, accPct);
        done = done || progress >= 90;
        break;
      case 'blind70':
        progress = ctx.blindOn ? Math.max(progress, accPct) : progress;
        done = done || (!!ctx.blindOn && accPct >= 70);
        break;
      case 'comeback': {
        // shaky first half: every weak phrase ended inside the first ~60%,
        // yet the final accuracy still landed at 80%+
        const dur = ctx.songDurationS ?? 0;
        const wl = entry.worstLines ?? [];
        if (!done && wl.length > 0 && dur > 0 && accPct >= 80) {
          const early = wl.every(l => l.endS <= dur * 0.6);
          if (early) { progress = 1; done = true; }
        }
        break;
      }
      case 'stretch': {
        // a hit note ≥3 semitones above the established comfortable high
        if (!done && ctx.peakHitMidi != null && ctx.usualHiMidi != null
            && ctx.peakHitMidi >= ctx.usualHiMidi + 3) {
          progress = 1; done = true;
        }
        break;
      }
      case 'decades3':
        progress = Math.max(progress, sessionDecades.length);
        done = done || sessionDecades.length >= q.goal;
        break;
      case 'midnight': {
        const h = ctx.finishedAt != null ? new Date(ctx.finishedAt).getHours() : -1;
        if (!done && h === 0) { progress = 1; done = true; }
        break;
      }
      case 'duet3':
        progress = Math.max(progress, sessionPartners.length);
        done = done || sessionPartners.length >= q.goal;
        break;
      case 'photo-finish': {
        if (!done && ctx.mode === 'battle' && ctx.meId && ctx.entries && ctx.entries.length >= 2) {
          const sorted = [...ctx.entries].sort((a, b) => b.total - a.total);
          const margin = sorted[0].total - sorted[1].total;
          if (sorted[0].playerId === ctx.meId && margin > 0 && margin < 100) {
            progress = 1; done = true;
          }
        }
        break;
      }
      default:
        break;
    }
    return { ...q, progress, done };
  });
}

/** Merge catalogue defs with stored progress into display-ready quests. */
export function questsFor(s: QuestStore): Quest[] {
  return QUEST_DEFS.map(d => ({
    ...d,
    progress: s.quests[d.id]?.progress ?? 0,
    done: s.quests[d.id]?.done,
    claimed: s.quests[d.id]?.claimed,
  }));
}

/** XP awarded for the song itself + any host-mission party bonus. */
export function songXp(entry: ResultLike): number {
  return Math.min(120, Math.max(0, Math.round((entry.total ?? 0) / 100)));
}

export interface EvalOutcome {
  state: QuestStore;
  /** quests newly completed by this song (still unclaimed) */
  completed: string[];
  /** XP just banked (song + mission bonus — quest XP lands on claim) */
  banked: number;
  levelBefore: number;
  levelAfter: number;
}

/**
 * Apply a finished song to the quest store: bank song XP, fold tonight's
 * accumulators (decade, duet partners), track the voice-range high-water,
 * and re-evaluate every quest. Pure — caller persists + surfaces toasts.
 */
export function evaluateResults(
  state: QuestStore,
  entry: ResultLike,
  ctx: QuestCtx = {},
  now = Date.now(),
): EvalOutcome {
  let s = rollSession(state, now);

  // session accumulators
  const decades = new Set(s.session.decades);
  if (ctx.songDecade != null && ctx.songDecade >= 1950) decades.add(Math.floor(ctx.songDecade / 10) * 10);
  const partners = new Set(s.session.partners);
  for (const p of ctx.partners ?? []) if (p && p !== ctx.meId) partners.add(p);
  const decadeArr = [...decades];
  const partnerArr = [...partners];

  // voice-range high-water: the comfortable hi only ratchets up when the
  // song was actually decent (we don't learn from a train wreck)
  let usualHi = s.usualHiMidi;
  if (ctx.peakHitMidi != null && (entry.accuracy ?? 0) >= 0.6) {
    usualHi = usualHi == null ? ctx.peakHitMidi : Math.max(usualHi, ctx.peakHitMidi);
  }

  const before = levelFor(s.xp).level;
  const banked = songXp(entry) + Math.max(0, Math.round(entry.bonus ?? 0));
  const gains = [
    ...(banked > 0 ? [{ at: now, xp: banked, why: 'Song + bonuses' }] : []),
    ...s.gains,
  ].slice(0, GAINS_MAX);

  s = {
    ...s,
    xp: s.xp + banked,
    usualHiMidi: usualHi,
    session: { ...s.session, decades: decadeArr, partners: partnerArr, songs: s.session.songs + 1 },
    gains,
  };

  // quest evaluation — against the UPDATED session accumulators
  const prev = questsFor(state); // done flags BEFORE this song
  const next = evaluateChallenges(
    entry, [], questsFor(s),
    // stretch is judged against the PRE-song comfortable high — the
    // ratcheted band already contains this peak, so nothing would qualify
    { ...ctx, usualHiMidi: state.usualHiMidi },
    decadeArr, partnerArr,
  );
  const quests: QuestStore['quests'] = {};
  const completed: string[] = [];
  for (const q of next) {
    const wasDone = prev.find(p => p.id === q.id)?.done;
    quests[q.id] = { progress: q.progress, done: q.done, claimed: q.claimed };
    if (q.done && !wasDone) completed.push(q.id);
  }
  return { state: { ...s, quests }, completed, banked, levelBefore: before, levelAfter: levelFor(s.xp).level };
}

/* ------------------------------- claiming ----------------------------- */

export interface ClaimOutcome {
  state: QuestStore;
  ok: boolean;
  xpGained: number;
  unlockId?: string;
  levelAfter: number;
  def?: QuestDef;
}

export function claimQuest(state: QuestStore, questId: string, now = Date.now()): ClaimOutcome {
  const def = DEF_BY_ID.get(questId);
  const q = state.quests[questId];
  if (!def || !q?.done || q.claimed) {
    return { state, ok: false, xpGained: 0, levelAfter: levelFor(state.xp).level, def };
  }
  const claimedUnlocks = def.unlock && !state.claimedUnlocks.includes(def.unlock)
    ? [...state.claimedUnlocks, def.unlock]
    : state.claimedUnlocks;
  const gains = [{ at: now, xp: def.xp, why: def.title }, ...state.gains].slice(0, GAINS_MAX);
  const xp = state.xp + def.xp;
  return {
    state: {
      ...state, xp, claimedUnlocks, gains,
      quests: { ...state.quests, [questId]: { ...q, claimed: true } },
    },
    ok: true, xpGained: def.xp, unlockId: def.unlock,
    levelAfter: levelFor(xp).level, def,
  };
}

/** any quest done but unclaimed → the bar's dot */
export function hasClaimable(s: QuestStore): boolean {
  return QUEST_DEFS.some(d => s.quests[d.id]?.done && !s.quests[d.id]?.claimed);
}

/* ------------------------------- unlocks ------------------------------ */

/** Is an unlock available? Quest-rewarded items land in claimedUnlocks on
 *  claim; level-gated items are simply there once the level is reached. */
export function isUnlocked(s: QuestStore, def: UnlockDef): boolean {
  if (s.claimedUnlocks.includes(def.id)) return true;
  if (def.req.level != null) return levelFor(s.xp).level >= def.req.level;
  if (def.req.quest) return !!s.quests[def.req.quest]?.claimed;
  return false;
}

/** progress 0..1 toward a locked item for the requirement bar */
export function unlockProgress(s: QuestStore, def: UnlockDef): number {
  if (isUnlocked(s, def)) return 1;
  if (def.req.level != null) return Math.min(1, levelFor(s.xp).level / def.req.level);
  if (def.req.quest) {
    const q = DEF_BY_ID.get(def.req.quest);
    const p = s.quests[def.req.quest]?.progress ?? 0;
    return q ? Math.min(1, p / q.goal) : 0;
  }
  return 0;
}

export function equip(state: QuestStore, kind: UnlockKind, id: string | undefined): QuestStore {
  return { ...state, equipped: { ...state.equipped, [kind]: id } };
}

export function equippedUnlock(state: QuestStore, kind: UnlockKind): UnlockDef | null {
  const id = state.equipped[kind];
  return id ? UNLOCKS.find(u => u.id === id) ?? null : null;
}

/* ------------------------- share-card backgrounds ---------------------- */

export const CARD_BACKGROUNDS: Record<string, [string, string, string]> = {
  default: ['#2a1257', '#141132', '#0a1a2f'],
  'bg-aurora': ['#0f3d3e', '#123a6b', '#1b0f3a'],
  'bg-sunset': ['#3d0f2e', '#5c1a3a', '#1a1033'],
  'bg-midnight': ['#060a1f', '#0d1638', '#141132'],
  'bg-gold': ['#3a2a05', '#2a1c08', '#14101f'],
};
