/**
 * UQ Stage Karaoke Engine — USDX-compatible timeline & exact 10,000-point scoring.
 *
 * Pure TypeScript module (no DOM dependencies) so it can be unit-tested directly.
 */

import type {
  ChartPhrase,
  EditableSongChart,
  StageActiveSinger,
  StageDifficulty,
  StageResultEntry,
} from './api';
import { beatToSec } from './chartUtils';

export const STAGE_RATINGS = [
  'Tone Deaf',
  'Amateur',
  'Wannabe',
  'Hopeful',
  'Rising Star',
  'Lead Singer',
  'Superstar',
  'ULTRASTAR',
] as const;

export function ratingForScore(total: number): string {
  if (total >= 9000) return STAGE_RATINGS[7];
  if (total >= 8000) return STAGE_RATINGS[6];
  if (total >= 7000) return STAGE_RATINGS[5];
  if (total >= 6000) return STAGE_RATINGS[4];
  if (total >= 5000) return STAGE_RATINGS[3];
  if (total >= 4000) return STAGE_RATINGS[2];
  if (total >= 2000) return STAGE_RATINGS[1];
  return STAGE_RATINGS[0];
}

export const DIFFICULTY_TOLERANCE: Record<StageDifficulty, number> = {
  easy: 2.0,    // ±2 semitones
  medium: 1.0,  // ±1 semitone
  hard: 0.6,    // ±0.6 semitones
};

export interface StageNote {
  id: string;
  phraseIdx: number;
  startS: number;
  endS: number;
  /** USDX pitch (0 = C3 / MIDI 48) */
  pitch: number;
  /** Target MIDI note (48 + pitch) */
  midi: number;
  type: ':' | '*' | 'F';
  text: string;
  /** Number of scoring ticks hit / total evaluated for fill rendering */
  hits: number;
  ticks: number;
}

export interface StagePhrase {
  index: number;
  part: 1 | 2 | 'both';
  startS: number;
  endS: number;
  notes: StageNote[];
  text: string;
  minPitch: number;
  maxPitch: number;
  /** Set once the phrase finishes */
  completed: boolean;
  accuracy: number;
  goldenHit: boolean;
}

/** The singer's weakest completed phrases — fuels the 'where you lost it' strip. */
export interface StageWorstLine {
  text: string;
  startS: number;
  endS: number;
  accuracy: number;
}

export function worstPhrases(track: StageTrack, n = 3): StageWorstLine[] {
  return track.phrases
    .filter(p => p.completed)
    .map(p => ({ text: p.text, startS: p.startS, endS: p.endS, accuracy: p.accuracy }))
    .sort((a, b) => a.accuracy - b.accuracy)
    .slice(0, n);
}

export interface StageTrack {
  part: 1 | 2;
  phrases: StagePhrase[];
  notes: StageNote[];
  totalWeight: number;
  totalScorablePhrases: number;
  endS: number;
}

export interface StageVerdict {
  id: number;
  text: string;
  cls: 'gold' | 'good' | 'ok' | 'meh' | 'bad' | 'p1' | 'p2' | 'p0';
  /** 'callout' = big center banner (milestones); 'judge' = small per-phrase pop in the singer's lane */
  kind?: 'callout' | 'judge';
  playerId?: string;
  tier?: 'perfect' | 'great' | 'good' | 'miss' | 'break';
}

export interface StageLiveScore {
  playerId: string;
  name: string;
  color: string;
  part: 1 | 2;
  noteScore: number;
  goldenScore: number;
  lineBonus: number;
  total: number;
  accuracy: number;
  streak: number;
  maxStreak: number;
  /** Latest detected vocal pitch folded into the active phrase's octave range (USDX pitch units) */
  foldedPitch: number | null;
  hitting: boolean;
  hittingGolden: boolean;
  /** Per-phrase judgement tallies (results screen) */
  judges: { perfect: number; great: number; good: number; miss: number };
}

/** Octave-invariant semitone distance (0..6) — matches USDX pitch evaluation. */
export function semitoneDistanceMod12(detectedMidi: number, targetMidi: number): number {
  const mod = (((detectedMidi - targetMidi) % 12) + 12) % 12;
  return Math.min(mod, 12 - mod);
}

/** Fold any detected MIDI pitch into the closest octave to a reference USDX pitch. */
export function foldMidiToUsdxPitch(detectedMidi: number, refUsdxPitch: number): number {
  let p = detectedMidi - 48;
  while (p - refUsdxPitch > 6) p -= 12;
  while (refUsdxPitch - p > 6) p += 12;
  return p;
}

function buildTrack(phrases: ChartPhrase[], bpm: number, gapMs: number, part: 1 | 2): StageTrack {
  const stagePhrases: StagePhrase[] = [];
  const allNotes: StageNote[] = [];
  let totalWeight = 0;
  let totalScorablePhrases = 0;
  let endS = 0;

  const sorted = [...phrases]
    .filter(ph => ph.notes.length > 0)
    .sort((a, b) => (a.notes[0]?.start ?? 0) - (b.notes[0]?.start ?? 0));

  sorted.forEach((ph, pi) => {
    const notes: StageNote[] = [];
    let minPitch = Infinity;
    let maxPitch = -Infinity;
    let phraseHasScorable = false;

    ph.notes.forEach((n, ni) => {
      const startS = beatToSec(n.start, bpm, gapMs);
      const endNS = Math.max(startS + 0.05, beatToSec(n.start + n.duration, bpm, gapMs));
      const weight = n.type === '*' ? 2 : n.type === ':' ? 1 : 0;
      if (weight > 0) {
        totalWeight += weight * Math.max(0.05, endNS - startS);
        phraseHasScorable = true;
      }
      if (n.pitch < minPitch) minPitch = n.pitch;
      if (n.pitch > maxPitch) maxPitch = n.pitch;
      if (endNS > endS) endS = endNS;

      const sn: StageNote = {
        id: `${part}-${pi}-${ni}`,
        phraseIdx: pi,
        startS,
        endS: endNS,
        pitch: n.pitch,
        midi: 48 + n.pitch,
        type: n.type,
        text: n.text,
        hits: 0,
        ticks: 0,
      };
      notes.push(sn);
      allNotes.push(sn);
    });

    if (notes.length) {
      if (phraseHasScorable) totalScorablePhrases++;
      stagePhrases.push({
        index: pi,
        part: ph.part,
        startS: notes[0].startS,
        endS: notes[notes.length - 1].endS,
        notes,
        text: notes.map(n => n.text).join('').replace(/\s+/g, ' ').trim(),
        minPitch: Number.isFinite(minPitch) ? minPitch : 12,
        maxPitch: Number.isFinite(maxPitch) ? maxPitch : 12,
        completed: false,
        accuracy: 0,
        goldenHit: false,
      });
    }
  });

  return { part, phrases: stagePhrases, notes: allNotes, totalWeight, totalScorablePhrases, endS };
}

/** Build Track 1 & Track 2 from an EditableSongChart (non-duet songs mirror Track 1 to Track 2 for 1v1 Duels!). */
export function buildStageTracks(chart: Pick<EditableSongChart, 'phrases' | 'bpm' | 'gapMs' | 'duet'>): {
  track1: StageTrack;
  track2: StageTrack;
  endS: number;
} {
  const bpm = chart.bpm || 120;
  const gapMs = chart.gapMs ?? 0;
  const isDuet = !!chart.duet && chart.phrases.some(p => p.part === 2 || p.part === 'both');

  const p1List = isDuet
    ? chart.phrases.filter(p => p.part === 1 || p.part === 'both')
    : chart.phrases;
  const p2List = isDuet
    ? chart.phrases.filter(p => p.part === 2 || p.part === 'both')
    : chart.phrases;

  const track1 = buildTrack(p1List, bpm, gapMs, 1);
  const track2 = buildTrack(p2List.length ? p2List : p1List, bpm, gapMs, 2);
  return { track1, track2, endS: Math.max(track1.endS, track2.endS) };
}

interface PlayerScorerState {
  singer: StageActiveSinger;
  track: StageTrack;
  rawNoteWeightedHits: number;
  rawGoldenWeightedHits: number;
  lineBonusEarned: number;
  totalHits: number;
  totalTicks: number;
  streak: number;
  maxStreak: number;
  foldedPitch: number | null;
  hitting: boolean;
  hittingGolden: boolean;
  lastEvalS: number;
  missRun: number;
  judges: { perfect: number; great: number; good: number; miss: number };
}

/**
 * Exact USDX-scale live scorer (9,000 note/golden pts + 1,000 line bonus = 10,000 max).
 */
export class StageScorer {
  private states: PlayerScorerState[];
  private tolerance: number;
  private onVerdict?: (v: StageVerdict) => void;
  private onGoldenHit?: (singer: StageActiveSinger) => void;
  private lastPhraseAccByPlayer = new Map<string, { idx: number; acc: number; golden: boolean }>();
  private lastVerdictPhraseByPlayer = new Map<string, number>();
  private awardedGoldenNotes = new Set<string>();

  constructor(opts: {
    singers: StageActiveSinger[];
    track1: StageTrack;
    track2: StageTrack;
    difficulty: StageDifficulty;
    onVerdict?: (v: StageVerdict) => void;
    onGoldenHit?: (singer: StageActiveSinger) => void;
  }) {
    this.tolerance = DIFFICULTY_TOLERANCE[opts.difficulty] ?? 1.0;
    this.onVerdict = opts.onVerdict;
    this.onGoldenHit = opts.onGoldenHit;
    this.states = opts.singers.map(singer => this.makeState(singer, singer.part === 2 ? opts.track2 : opts.track1));
  }

  private makeState(singer: StageActiveSinger, track: StageTrack): PlayerScorerState {
    return {
      singer,
      track,
      rawNoteWeightedHits: 0,
      rawGoldenWeightedHits: 0,
      lineBonusEarned: 0,
      totalHits: 0,
      totalTicks: 0,
      streak: 0,
      maxStreak: 0,
      foldedPitch: null,
      hitting: false,
      hittingGolden: false,
      lastEvalS: -1,
      missRun: 0,
      judges: { perfect: 0, great: 0, good: 0, miss: 0 },
    };
  }

  /** Seat a late joiner mid-song — they start scoring from the next tick. */
  addSinger(singer: StageActiveSinger, track1: StageTrack, track2: StageTrack): void {
    if (this.states.some(s => s.singer.playerId === singer.playerId)) return;
    this.states.push(this.makeState(singer, singer.part === 2 ? track2 : track1));
  }

  getTrackFor(playerId: string): StageTrack | null {
    return this.states.find(s => s.singer.playerId === playerId)?.track ?? null;
  }

  /**
   * Evaluate one frame at media timestamp `posS` given each player's current MIDI pitch.
   * `lagSByPlayerId` optionally shifts each player's scoring window earlier — used to
   * compensate per-singer mic lag (e.g. a phone's own capture+network offset) so laggy
   * mics aren't scored against notes they already passed.
   */
  tick(mediaPosS: number, pitchByPlayerId: Map<string, number | null>, lagSByPlayerId?: Map<string, number>): StageLiveScore[] {
    for (const st of this.states) {
      const posS = Math.max(0, mediaPosS - (lagSByPlayerId?.get(st.singer.playerId) ?? 0));
      const prevS = st.lastEvalS >= 0 ? Math.max(posS - 0.08, Math.min(posS, st.lastEvalS)) : Math.max(0, posS - 0.02);
      const dt = Math.max(0, posS - prevS);
      st.lastEvalS = posS;

      const midi = pitchByPlayerId.get(st.singer.playerId) ?? null;
      const activePhrase = st.track.phrases.find(p => posS >= p.startS - 0.15 && posS <= p.endS + 0.15)
        ?? st.track.phrases.find(p => p.startS >= posS)
        ?? st.track.phrases[st.track.phrases.length - 1];
      const activeNote = activePhrase?.notes.find(n => posS >= n.startS && posS <= n.endS) ?? null;

      st.hitting = false;
      st.hittingGolden = false;

      if (midi != null && activePhrase) {
        const refPitch = activeNote ? activeNote.pitch : (activePhrase.minPitch + activePhrase.maxPitch) / 2;
        st.foldedPitch = foldMidiToUsdxPitch(midi, refPitch);
      } else {
        st.foldedPitch = null;
      }

      if (activePhrase && dt > 0) {
        for (const n of activePhrase.notes) {
          const overlap = Math.min(posS, n.endS) - Math.max(prevS, n.startS);
          if (overlap <= 0) continue;
          if (n.type === 'F') {
            // Freestyle notes glow whenever the singer vocalizes
            if (midi != null) {
              n.ticks += overlap;
              n.hits += overlap;
              st.hitting = true;
            }
          } else {
            n.ticks += overlap;
            st.totalTicks += overlap;
            const weight = n.type === '*' ? 2 : 1;
            if (midi != null && semitoneDistanceMod12(midi, n.midi) <= this.tolerance) {
              n.hits += overlap;
              st.totalHits += overlap;
              st.hitting = true;
              if (n.type === '*') {
                st.hittingGolden = true;
                st.rawGoldenWeightedHits += weight * overlap;
              } else {
                st.rawNoteWeightedHits += weight * overlap;
              }
            }
          }
        }
      }

      // Award golden sparkle chime the instant a golden note completes with >= 55% hit accuracy
      for (const n of st.track.notes) {
        if (n.type !== '*' || posS <= n.endS) continue;
        const gKey = `${st.singer.playerId}:${n.id}`;
        if (this.awardedGoldenNotes.has(gKey)) continue;
        this.awardedGoldenNotes.add(gKey);
        if (n.ticks > 0 && n.hits / n.ticks >= 0.55) {
          this.onGoldenHit?.(st.singer);
        }
      }

      // Check completed phrases for USDX Line Bonus (up to 1,000 pts total across all phrases)
      for (const ph of st.track.phrases) {
        if (ph.completed || posS <= ph.endS + 0.08) continue;
        ph.completed = true;
        let phTicks = 0;
        let phHits = 0;
        let goldenHit = false;
        for (const n of ph.notes) {
          if (n.type === 'F') continue;
          phTicks += n.ticks;
          phHits += n.hits;
          if (n.type === '*' && n.ticks > 0 && n.hits / n.ticks >= 0.55) goldenHit = true;
        }
        const acc = phTicks > 0 ? phHits / phTicks : 0;
        ph.accuracy = acc;
        ph.goldenHit = goldenHit;

        if (st.track.totalScorablePhrases > 0 && phTicks > 0) {
          const perPhraseMax = 1000 / st.track.totalScorablePhrases;
          // USDX-style curve: >= 90% gets full line bonus; 55%..90% ramps linearly; < 55% gets 0
          const bonusFrac = acc >= 0.9 ? 1 : acc >= 0.55 ? (acc - 0.55) / 0.35 : 0;
          st.lineBonusEarned += perPhraseMax * bonusFrac;
        }

        if (phTicks > 0) {
          const wasMissRun = st.missRun;
          if (acc >= 0.7) {
            st.streak++;
            if (st.streak > st.maxStreak) st.maxStreak = st.streak;
            st.missRun = 0;
            // Mercy callout: climbing back after a long run of missed lines is a moment
            if (wasMissRun >= 4) {
              const multi = this.states.length > 1;
              this.onVerdict?.({
                id: Date.now() + ph.index + 5,
                text: `💪 ${multi ? `${st.singer.name} · ` : ''}BIG COMEBACK!`,
                cls: 'gold',
                kind: 'judge',
              });
            }
          } else {
            if (st.streak >= 3) {
              this.onVerdict?.({ id: Date.now() + ph.index + 7, text: 'streak lost', cls: 'meh', kind: 'judge', playerId: st.singer.playerId, tier: 'break' });
            }
            st.streak = 0;
            st.missRun++;
          }
          const tier: NonNullable<StageVerdict['tier']> = acc >= 0.94 ? 'perfect' : acc >= 0.82 ? 'great' : acc >= 0.7 ? 'good' : 'miss';
          if (tier === 'perfect') st.judges.perfect++;
          else if (tier === 'great') st.judges.great++;
          else if (tier === 'good') st.judges.good++;
          else st.judges.miss++;
          // Party-kind judgements: a singer whose overall accuracy is collapsing sees
          // gentle encouragement on alternate misses instead of a wall of red MISS pops.
          const overallAcc = st.totalTicks > 0 ? st.totalHits / st.totalTicks : 1;
          const struggling = tier === 'miss' && overallAcc < 0.55;
          const suppressMiss = struggling && st.missRun % 2 === 0;
          if (!suppressMiss) {
            const softText = st.missRun % 4 === 1 ? 'ALMOST!' : 'KEEP GOING!';
            this.onVerdict?.({
              id: Date.now() + ph.index,
              text: tier === 'perfect' ? 'PERFECT' : tier === 'great' ? 'GREAT' : tier === 'good' ? 'GOOD'
                : struggling ? softText : 'MISS',
              cls: 'ok',
              kind: 'judge',
              playerId: st.singer.playerId,
              tier,
            });
          }
        }

        this.lastPhraseAccByPlayer.set(st.singer.playerId, { idx: ph.index, acc, golden: goldenHit });

        // Tasteful milestone-only callouts (never spam every phrase!)
        if (phTicks > 0) {
          const multi = this.states.length > 1;
          const prefix = multi ? `${st.singer.name} · ` : '';
          const lastV = this.lastVerdictPhraseByPlayer.get(st.singer.playerId) ?? -99;
          const playerCls = multi ? (st.singer.part === 2 ? 'p2' : 'p1') : 'gold';

          let callout: { text: string; cls: StageVerdict['cls'] } | null = null;
          if (st.streak === 3) {
            callout = { text: `🔥 ${prefix}3× STREAK!`, cls: 'gold' };
          } else if (st.streak === 5) {
            callout = { text: `⚡ ${prefix}5× ON FIRE!`, cls: 'gold' };
          } else if (st.streak === 8) {
            callout = { text: `👑 ${prefix}8× UNSTOPPABLE!`, cls: 'gold' };
          } else if (st.streak >= 10 && st.streak % 5 === 0) {
            callout = { text: `🌟 ${prefix}${st.streak}× LEGENDARY!`, cls: 'gold' };
          } else if (goldenHit) {
            callout = { text: `✨ ${prefix}GOLDEN LINE!`, cls: 'gold' };
          } else if (acc >= 0.94 && ph.index - lastV >= 3) {
            callout = { text: `✨ ${prefix}PERFECT!`, cls: playerCls };
          }

          if (callout) {
            this.lastVerdictPhraseByPlayer.set(st.singer.playerId, ph.index);
            this.onVerdict?.({ id: Date.now() + ph.index, text: callout.text, cls: callout.cls });
          }
        }
      }
    }

    return this.getLiveScores();
  }

  getLiveScores(): StageLiveScore[] {
    return this.states.map(st => {
      const denom = Math.max(0.1, st.track.totalWeight);
      const noteScore = Math.min(9000, Math.round((st.rawNoteWeightedHits / denom) * 9000));
      const goldenScore = Math.min(9000 - noteScore, Math.round((st.rawGoldenWeightedHits / denom) * 9000));
      const lineBonus = Math.min(1000, Math.round(st.lineBonusEarned));
      const total = Math.min(10000, noteScore + goldenScore + lineBonus);
      const accuracy = st.totalTicks > 0 ? Math.round((st.totalHits / st.totalTicks) * 100) : 0;
      return {
        playerId: st.singer.playerId,
        name: st.singer.name,
        color: st.singer.color,
        part: st.singer.part,
        noteScore,
        goldenScore,
        lineBonus,
        total,
        accuracy,
        streak: st.streak,
        maxStreak: st.maxStreak,
        foldedPitch: st.foldedPitch,
        hitting: st.hitting,
        hittingGolden: st.hittingGolden,
        judges: { ...st.judges },
      };
    });
  }

  getResults(): StageResultEntry[] {
    return this.getLiveScores().map(sc => ({
      playerId: sc.playerId,
      name: sc.name,
      color: sc.color,
      part: sc.part,
      noteScore: sc.noteScore,
      goldenScore: sc.goldenScore,
      lineBonus: sc.lineBonus,
      total: sc.total,
      accuracy: sc.accuracy,
      maxStreak: sc.maxStreak,
      judges: { ...sc.judges },
      rating: ratingForScore(sc.total),
    }));
  }
}
