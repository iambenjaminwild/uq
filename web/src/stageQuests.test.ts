import { describe, expect, it } from 'vitest';
import {
  CHALLENGES, QUEST_DEFS, SECRETS, UNLOCKS,
  claimQuest, equip, equippedUnlock, evaluateChallenges, evaluateResults,
  hasClaimable, isUnlocked, levelFor, questsFor, rollSession, songXp,
  unlockProgress, xpForLevel,
} from './stageQuests';
import type { Quest, QuestStore, ResultLike } from './stageQuests';

const entry = (over: Partial<ResultLike> = {}): ResultLike => ({
  total: 7500, accuracy: 0.85, maxStreak: 6, goldenScore: 400, ...over,
});

const store = (over: Partial<QuestStore> = {}): QuestStore => ({
  xp: 0,
  quests: {},
  claimedUnlocks: [],
  equipped: {},
  session: { date: '2026-1-1', decades: [], partners: [], songs: 0 },
  gains: [],
  usualHiMidi: null,
  ...over,
});

const quests = (defs = QUEST_DEFS): Quest[] => defs.map(d => ({ ...d, progress: 0 }));

describe('levelFor', () => {
  it('starts at level 1', () => {
    expect(levelFor(0)).toEqual({ level: 1, into: 0, next: xpForLevel(1), pct: 0 });
  });
  it('climbs with growing thresholds', () => {
    expect(levelFor(xpForLevel(1)).level).toBe(2);
    expect(levelFor(xpForLevel(1) + xpForLevel(2) - 1).level).toBe(2);
    expect(levelFor(xpForLevel(1) + xpForLevel(2)).level).toBe(3);
    expect(levelFor(10_000).level).toBeGreaterThan(10);
  });
  it('reports percent into the level', () => {
    const { into, next, pct } = levelFor(xpForLevel(1) / 2);
    expect(into).toBe(Math.floor(xpForLevel(1) / 2));
    expect(pct).toBe(Math.round((into / next) * 100));
  });
});

describe('songXp', () => {
  it('divides the score down and caps it', () => {
    expect(songXp(entry({ total: 7500 }))).toBe(75);
    expect(songXp(entry({ total: 0 }))).toBe(0);
    expect(songXp(entry({ total: 10_000 }))).toBe(100);
    expect(songXp(entry({ total: 99_999 }))).toBe(120); // cap
  });
});

describe('evaluateChallenges', () => {
  it('golden5 counts golden hits per song', () => {
    const out = evaluateChallenges(entry(), [], quests(), { goldenHits: 5 });
    expect(out.find(q => q.id === 'golden5')!.done).toBe(true);
    expect(out.find(q => q.id === 'golden5')!.progress).toBe(5);
  });
  it('streak tracks best-of', () => {
    const out = evaluateChallenges(entry({ maxStreak: 12 }), [], quests());
    expect(out.find(q => q.id === 'streak10')!.done).toBe(true);
    expect(out.find(q => q.id === 'streak20')!.done).toBeFalsy();
  });
  it('perfect90 needs 90% accuracy', () => {
    const yes = evaluateChallenges(entry({ accuracy: 0.91 }), [], quests());
    const no = evaluateChallenges(entry({ accuracy: 0.89 }), [], quests());
    expect(yes.find(q => q.id === 'perfect90')!.done).toBe(true);
    expect(no.find(q => q.id === 'perfect90')!.done).toBeFalsy();
    expect(no.find(q => q.id === 'perfect90')!.progress).toBe(89);
  });
  it('blind70 only scores when bars were actually on', () => {
    const off = evaluateChallenges(entry({ accuracy: 0.9 }), [], quests(), { blindOn: false });
    const on = evaluateChallenges(entry({ accuracy: 0.9 }), [], quests(), { blindOn: true });
    expect(off.find(q => q.id === 'blind70')!.done).toBeFalsy();
    expect(on.find(q => q.id === 'blind70')!.done).toBe(true);
  });
  it('comeback: weak phrases all early + solid finish', () => {
    const ctx = { songDurationS: 200 };
    const weakEarly = entry({ accuracy: 0.82, worstLines: [{ startS: 10, endS: 30 }, { startS: 60, endS: 90 }] });
    const weakLate = entry({ accuracy: 0.82, worstLines: [{ startS: 150, endS: 180 }] });
    expect(evaluateChallenges(weakEarly, [], quests(), ctx).find(q => q.id === 'comeback')!.done).toBe(true);
    expect(evaluateChallenges(weakLate, [], quests(), ctx).find(q => q.id === 'comeback')!.done).toBeFalsy();
  });
  it('stretch needs a peak ≥3 semitones over the usual high', () => {
    const ctx = { peakHitMidi: 70, usualHiMidi: 66 };
    expect(evaluateChallenges(entry(), [], quests(), ctx).find(q => q.id === 'stretch')!.done).toBe(true);
    const same = evaluateChallenges(entry(), [], quests(), { peakHitMidi: 68, usualHiMidi: 66 });
    expect(same.find(q => q.id === 'stretch')!.done).toBeFalsy();
    // no established range → nothing to compare
    const first = evaluateChallenges(entry(), [], quests(), { peakHitMidi: 80, usualHiMidi: null });
    expect(first.find(q => q.id === 'stretch')!.done).toBeFalsy();
  });
  it('decades3 uses the session set', () => {
    expect(evaluateChallenges(entry(), [], quests(), {}, [1970, 1980, 1990]).find(q => q.id === 'decades3')!.done).toBe(true);
    expect(evaluateChallenges(entry(), [], quests(), {}, [1990, 1990]).find(q => q.id === 'decades3')!.done).toBeFalsy();
  });
  it('secrets: midnight hour', () => {
    const midnight = new Date(2026, 5, 15, 0, 30).getTime();
    const nine = new Date(2026, 5, 15, 21, 0).getTime();
    expect(evaluateChallenges(entry(), [], quests(SECRETS), { finishedAt: midnight }).find(q => q.id === 'midnight')!.done).toBe(true);
    expect(evaluateChallenges(entry(), [], quests(SECRETS), { finishedAt: nine }).find(q => q.id === 'midnight')!.done).toBeFalsy();
  });
  it('secrets: 3 distinct duet partners', () => {
    const out = evaluateChallenges(entry(), [], quests(SECRETS), {}, [], ['p1', 'p2', 'p3']);
    expect(out.find(q => q.id === 'duet3')!.done).toBe(true);
  });
  it('secrets: battle won by under 100 points', () => {
    const me = entry({ playerId: 'me', total: 5000 });
    const rival = entry({ playerId: 'them', total: 4950 });
    const ctx = { mode: 'battle', meId: 'me', entries: [me, rival] };
    expect(evaluateChallenges(me, [], quests(SECRETS), ctx).find(q => q.id === 'photo-finish')!.done).toBe(true);
    const blowout = { ...ctx, entries: [me, entry({ playerId: 'them', total: 3000 })] };
    expect(evaluateChallenges(me, [], quests(SECRETS), blowout).find(q => q.id === 'photo-finish')!.done).toBeFalsy();
    // losing doesn't count
    const lost = { ...ctx, entries: [me, entry({ playerId: 'them', total: 5100 })] };
    expect(evaluateChallenges(me, [], quests(SECRETS), lost).find(q => q.id === 'photo-finish')!.done).toBeFalsy();
  });
});

describe('evaluateResults', () => {
  it('banks song XP, records gains, levels up', () => {
    const s = store({ xp: xpForLevel(1) - 10 }); // 10 xp from level 2
    const out = evaluateResults(s, entry({ total: 7500 }), {});
    expect(out.banked).toBe(75);
    expect(out.levelBefore).toBe(1);
    expect(out.levelAfter).toBe(2);
    expect(out.state.gains[0].xp).toBe(75);
  });
  it('includes mission bonus in XP', () => {
    const out = evaluateResults(store(), entry({ total: 1000, bonus: 25 }), {});
    expect(out.banked).toBe(10 + 25);
  });
  it('accumulates tonight decades + partners, rolls over next day', () => {
    let s = evaluateResults(store(), entry(), { songDecade: 1995, partners: ['p1', 'p2'] }).state;
    expect(s.session.decades).toEqual([1990]);
    expect(s.session.partners).toEqual(['p1', 'p2']);
    const nextDay = rollSession(s, new Date(2026, 5, 20).getTime());
    expect(nextDay.session.decades).toEqual([]);
    expect(nextDay.session.partners).toEqual([]);
  });
  it('voice-range high-water only ratchets on decent songs', () => {
    let s = evaluateResults(store(), entry({ accuracy: 0.8 }), { peakHitMidi: 65 }).state;
    expect(s.usualHiMidi).toBe(65);
    s = evaluateResults(s, entry({ accuracy: 0.3 }), { peakHitMidi: 75 }).state;
    expect(s.usualHiMidi).toBe(65); // train wreck doesn't teach
    s = evaluateResults(s, entry({ accuracy: 0.9 }), { peakHitMidi: 75 }).state;
    expect(s.usualHiMidi).toBe(75);
  });
  it('stretch compares against the PRE-song high-water', () => {
    const s = store({ usualHiMidi: 66 });
    const out = evaluateResults(s, entry({ accuracy: 0.9 }), { peakHitMidi: 69 });
    expect(out.completed).toContain('stretch');
  });
  it('marks quests done → claimable dot', () => {
    const out = evaluateResults(store(), entry({ accuracy: 0.95 }), {});
    expect(out.completed).toContain('perfect90');
    expect(hasClaimable(out.state)).toBe(true);
  });
});

describe('claimQuest', () => {
  const doneStore = () => {
    const s = store();
    s.quests = { perfect90: { progress: 90, done: true } };
    return s;
  };
  it('banks XP + registers the unlock', () => {
    const out = claimQuest(doneStore(), 'perfect90');
    expect(out.ok).toBe(true);
    expect(out.xpGained).toBe(100);
    expect(out.unlockId).toBe('title-pitch-perfect');
    expect(out.state.claimedUnlocks).toContain('title-pitch-perfect');
    expect(hasClaimable(out.state)).toBe(false);
  });
  it('refuses unfinished or double claims', () => {
    expect(claimQuest(store(), 'perfect90').ok).toBe(false);
    expect(claimQuest(claimQuest(doneStore(), 'perfect90').state, 'perfect90').ok).toBe(false);
  });
});

describe('unlocks', () => {
  it('level-gated items open at the level', () => {
    const crown = UNLOCKS.find(u => u.id === 'acc-crown')!;
    expect(isUnlocked(store(), crown)).toBe(false);
    // enough xp for level 7
    let xp = 0; for (let l = 1; l < 7; l++) xp += xpForLevel(l);
    expect(isUnlocked(store({ xp }), crown)).toBe(true);
  });
  it('quest-gated items open on claim, not on done', () => {
    const title = UNLOCKS.find(u => u.id === 'title-pitch-perfect')!;
    const s = store({ quests: { perfect90: { progress: 90, done: true } } });
    expect(isUnlocked(s, title)).toBe(false);
    const claimed = claimQuest(s, 'perfect90').state;
    expect(isUnlocked(claimed, title)).toBe(true);
  });
  it('unlockProgress reports partial work', () => {
    const title = UNLOCKS.find(u => u.id === 'title-pitch-perfect')!;
    const s = store({ quests: { perfect90: { progress: 45, done: false } } });
    expect(unlockProgress(s, title)).toBeCloseTo(0.5);
  });
  it('equip sets the slot', () => {
    const s = equip(store(), 'title', 'title-veteran');
    expect(equippedUnlock(s, 'title')?.name).toBe('Stage Veteran');
    expect(equip(s, 'title', undefined).equipped.title).toBeUndefined();
  });
});

describe('catalogue sanity', () => {
  it('every quest unlock reference resolves to a real unlock', () => {
    const ids = new Set(UNLOCKS.map(u => u.id));
    for (const q of QUEST_DEFS) if (q.unlock) expect(ids.has(q.unlock)).toBe(true);
  });
  it('every quest-gated unlock points at a real quest', () => {
    const ids = new Set(QUEST_DEFS.map(q => q.id));
    for (const u of UNLOCKS) if (u.req.quest) expect(ids.has(u.req.quest)).toBe(true);
  });
  it('secrets carry hints', () => {
    for (const s of SECRETS) expect(s.hint).toBeTruthy();
  });
  it('all challenges evaluated are in the catalogue', () => {
    const ids = new Set(CHALLENGES.map(c => c.id));
    for (const q of questsFor(store())) if (q.kind === 'challenge') expect(ids.has(q.id)).toBe(true);
  });
});
