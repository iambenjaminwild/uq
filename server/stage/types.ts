/**
 * UQ Stage — shared state types for the room, phases, modes and mini-games.
 */

import type { UqLiveState } from '../uqlive.js';

export type StagePhase = 'menu' | 'lobby' | 'intro' | 'mode-select' | 'minigame-pick' | 'minigame-lobby' | 'trivia' | 'hitlist' | 'select' | 'battle-vote' | 'bracket' | 'countdown' | 'singing' | 'results' | 'awards' | 'uqlive';
export type StageMode = 'karaoke' | 'duets' | 'duel' | 'battle' | 'minigames' | 'uqlive' | 'practice';
/** Vocal track mix while singing — instrumental/guide are mid/side vocal-reduce until separated stems land. */
export type StageTrackMode = 'original' | 'instrumental' | 'guide';
export type StageMiniGameKind = 'trivia' | 'pass-the-mic' | 'blind-bars' | 'finish-lyric' | 'medley' | 'hitlist';
export type StagePlayStyle = 'party' | 'manual';
export type StageDifficulty = 'easy' | 'medium' | 'hard';
export type StageMicMode = 'phone' | 'tv-1' | 'tv-2' | 'tv-3' | 'tv-4' | 'none';
export type StagePlayerRole = 'player' | 'audience';

export interface StageSongRecordHint {
  score: number;
  playerName: string;
}

export interface StageAward {
  id: 'pitch-perfectionist' | 'golden-magnet' | 'crowd-favourite' | 'longest-streak' | 'comeback' | 'party-mvp';
  icon: string;
  title: string;
  subtitle: string;
  winnerName: string;
  winnerColor: string;
  winnerAvatar?: string;
  winnerAvatarUrl?: string | null;
  winnerAvatarFrame?: string;
  statLabel: string;
}

export interface StageAwardsState {
  awards: StageAward[];
  index: number;
  finished: boolean;
  totalSongs: number;
}

export interface StageMedleyState {
  songIds: string[];
  index: number;
  total: number;
  sliceSec: number;
  scores: Record<string, { name: string; color: string; avatar?: string; avatarUrl?: string | null; avatarFrame?: string; total: number }>;
}

export interface StageTriviaQuestion {
  id: string;
  kind: 'audio' | 'cover' | 'year' | 'truefalse' | 'video' | 'spotle';
  prompt: string;
  songId: string;
  title: string;
  artist: string;
  year?: string;
  hasCover?: boolean;
  hasAudio?: boolean;
  hasVideo?: boolean;
  /** Progressive Spotle-style clue cards for 'spotle' ("What Artist Am I?") */
  clues?: { label: string; value: string }[];
  /** Extra reveal explanation (e.g. for True/False) */
  factDetail?: string;
  options: string[];
  correctIdx: number;
}

export interface StageTriviaAnswer {
  /** -1 for a wrong free-text Spotle guess */
  optionIdx: number;
  at: number;
  correct: boolean;
  points: number;
  /** Spotle: the artist the player typed */
  guess?: string;
  /** Spotle: wrong, but same genre and era as the answer */
  close?: boolean;
}

export interface StageTriviaScore {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  isAudience?: boolean;
  score: number;
  correctCount: number;
  streak: number;
}

export interface StageTriviaState {
  id: string;
  questions: StageTriviaQuestion[];
  index: number;
  questionStartedAt: number;
  endsAt: number;
  revealed: boolean;
  /** When the auto-advance fires after reveal (null while answering) */
  revealEndsAt?: number | null;
  finished: boolean;
  /** playerId -> answer for current question */
  answers: Record<string, StageTriviaAnswer>;
  /** playerId -> cumulative score */
  scores: Record<string, StageTriviaScore>;
}

export type StageTriviaFormat = 'audio' | 'truefalse' | 'cover' | 'video' | 'spotle' | 'year';

/** Per-game-mode quick options (Mode Options drawer). */
export interface StageModeOptions {
  trivia: { rounds: number; secondsPerQuestion: number; formats: StageTriviaFormat[]; closeMissClip: boolean; backwardsAudio: boolean };
  passTheMic: { intervalSec: number; order: 'fixed' | 'random' }; // intervalSec 0 = Random Chaos 8-20s
  medley: { songs: number; sliceSec: number; filter: string };
  finishLyric: { everyNth: number; vocals: 'mute' | 'faint'; songs: number };
  blindBars: { difficulty: 'mild' | 'standard' | 'hardcore' };
  hitlist: {
    teamMode: 'solo' | 'pairs' | 'teams';
    chartSongs: number;
    /** quick-setup draw source: '' = the shelf on the carousel, 'all' = whole
     *  library, 'decade:1980s' / 'genre:rock' = metadata cuts */
    source: string;
    /** type = free-text pad; choice = four title buttons (easier — no artist bonus) */
    answerMode: 'type' | 'choice';
  };
  battle: { voteSecs: number; optionsPerVote: number; bracketSize: number };
  singing: { difficulty: 'easy' | 'medium' | 'hard'; autoRotate: boolean; noFail: boolean };
}

export interface StageSettings {
  modeOptions: StageModeOptions;
  narratorEnabled: boolean;
  /** Show Tony's lines as subtitles on the TV (works even with his voice off) */
  narratorCaptions: boolean;
  /** Tony's voice volume 0–1, independent of music */
  narratorVolume: number;
  /** Tony's speaking speed multiplier (0.75–1.4) */
  narratorSpeed: number;
  /** What plays under Tony in the intro video: its own soundtrack, nothing, or a random library song */
  introSound: 'bgm' | 'video' | 'muted' | 'library';
  showIntroTutorial: boolean;
  /** Cycle a "how it works" card in the lobby while players join (skippable on TV) */
  lobbyHowToEnabled: boolean;
  modeVotingEnabled: boolean;
  micMonitorEnabled: boolean;
  micMonitorVolume: number;
  songPreviewEnabled: boolean;
  partyAwardsEnabled: boolean;
  audienceTwistsEnabled: boolean;
  surprisesEnabled: boolean;
  /** Per-kind surprise switches — sabotages (vanish/blind/speedup) default off */
  surpriseKinds: Record<StageSurpriseKind, boolean>;
  missionsEnabled: boolean;
  /** Audience predictions & crowd-voted surprises */
  crowdGamesEnabled: boolean;
  /** Short UI sounds on the TV for carousel moves, selections and errors */
  uiSfxEnabled: boolean;
  /** Which engine plays songs from the shared queue: browser Stage, patched USDX, or auto */
  queueEngine: 'auto' | 'stage' | 'usdx';
  /** Default vocal track mix for songs (per-song override via stageStart; practice runs default to guide) */
  trackMode: StageTrackMode;
  /** Audio censoring of masked '*' lyric syllables during singing: silence them or bleep over */
  censorAudio: 'off' | 'mute' | 'beep';
  maxPlayers: number;
  /** Streamer mode — obscures the lobby join code/QR on the TV for broadcasts:
   *  'blur' keeps the layout but blurs it, 'hide' removes the join block */
  streamMode: 'off' | 'blur' | 'hide';
  /** Host safe mode — kid/work parties: no photo avatars, crowd reactions only
   *  from joined seats, typed trivia answers hidden on the TV until reveal */
  safeMode: boolean;
  /** Shake-to-cheer — phones can send motion/clap cheers that feed the crowd
   *  energy meter. Emoji taps are unaffected; this gates only cheer-flagged
   *  reactions (shake + hold-to-charge clap). */
  cheerEnabled: boolean;
  /** Whole-TV UI scale (1 = standard, 1.15 = large, 1.3 = huge) for big rooms
   *  where on-screen text is hard to read from the couch */
  tvTextScale?: number;
  /** Family mode — one switch composing kid-safe behaviour: forces safeMode,
   *  censorAudio 'beep' and trackMode 'instrumental'; the three guarded
   *  settings can't be weakened again until family mode is switched off
   *  with the host PIN. */
  familyMode?: boolean;
  /** Feature flags — disabled modes vanish from mode-select and are rejected
      by /api/stage/mode, so a bad mode can be killed without a rollback. */
  disabledModes?: StageMode[];
}

export interface StageModeVote {
  votes: Record<string, StageMode>;
  voterNames: Record<string, string>;
  endsAt: number;
  winnerMode: StageMode | null;
}

export interface StagePlayer {
  id: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  role: StagePlayerRole;
  vip: boolean;
  ready: boolean;
  micMode: StageMicMode;
  joinedAt: number;
  lastSeen: number;
  /** false while their socket is gone but the ghost-seat grace window is open —
   *  the lobby shows "reconnecting" instead of pretending all is well. */
  connected?: boolean;
  /** Linked UQ roster player (one identity across UQ, Stage & USDX) */
  uqPlayerId?: string | null;
}

export interface StageActiveSinger {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  part: 1 | 2;
  micMode: StageMicMode;
}

/** The singer's weakest phrases — 'where you lost it' strip on the results card. */
export interface StageWorstLine {
  text: string;
  startS: number;
  endS: number;
  accuracy: number;
}

export interface StageResultEntry {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  part: 1 | 2;
  noteScore: number;
  goldenScore: number;
  lineBonus: number;
  total: number;
  accuracy: number;
  maxStreak: number;
  rating: string;
  /** Party points from surprises & secret missions (kept separate from the 0–10000 score) */
  bonus?: number;
  mission?: StageMission | null;
  worstLines?: StageWorstLine[];
}

export type StageSurpriseKind = 'golden-rush' | 'lyrics-vanish' | 'blind' | 'speedup';

export type StageMissionKind = 'golden' | 'accuracy' | 'streak' | 'score' | 'beat';

export interface StageMission {
  playerId: string;
  name: string;
  kind: StageMissionKind;
  text: string;
  target: number;
  rivalName?: string;
  bonus: number;
  done?: boolean;
}

export interface StagePredictionPick {
  voterId: string;
  name: string;
  /** singer playerId ('winner') or 'over' / 'under' ('overunder') */
  pick: string;
}

export interface StagePredictions {
  kind: 'winner' | 'overunder';
  line: number;
  locksAt: number;
  picks: StagePredictionPick[];
}

export interface StagePredictionResult {
  kind: 'winner' | 'overunder';
  line: number;
  outcome: string;
  outcomeLabel: string;
  winners: { voterId: string; name: string }[];
  total: number;
}

export interface StageResults {
  /** True when this run was practice — private, no awards/records/leaderboard */
  practice?: boolean;
  songId: string;
  title: string;
  artist: string;
  difficulty: StageDifficulty;
  mode: StageMode;
  finishedAt: number;
  entries: StageResultEntry[];
  /** Populated when this song resolved a tournament bracket match */
  tournamentMatchId?: string | null;
  tournamentWinnerName?: string | null;
  tournamentChampionName?: string | null;
  /** Career record callout */
  recordBroken?: boolean;
  previousRecord?: StageSongRecordHint | null;
  /** Crowd prediction outcome (who called it) */
  prediction?: StagePredictionResult | null;
  /** This was the flagged final song of the night — TV sweeps to the awards */
  finalSong?: boolean;
}


/** A selector shelf — builtin smart playlist, generated auto shelf, curated
 *  pack import, or host-made manual list. Evaluated on the host. */
export interface StageCollectionMeta {
  coverVersion?: number;
  id: string;
  name: string;
  kind: 'builtin' | 'auto' | 'pack' | 'manual';
  icon?: string;
  songIds: string[];
  covers?: string[];
  /** pack: entries that matched the library */
  matched?: number;
  pinned: boolean;
  custom: boolean;
}


export type StageHitListRoundKind = 'five' | 'buzzer' | 'intros' | 'chart' | 'sing';

export interface StageHitListAnswer {
  songGuess?: string;
  artistGuess?: string;
  /** skipped via the team's one Chart Rundown pass */
  skipped?: boolean;
  song: boolean;
  artist: boolean;
  points: number;
  /** Sing It Back bonus folded into `points` after the sing window (subset). */
  singBonus?: number;
  /** host overruled the matcher after reveal */
  overridden?: 'accept' | 'reject';
  at: number;
}

export interface StageHitListTeam {
  id: string;
  name: string;
  color: string;
  playerIds: string[];
  score: number;
  /** Chart Rundown passes remaining (starts at 1) */
  skips: number;
}

export interface StageHitListRound {
  kind: StageHitListRoundKind;
  songId: string;
  /** Spoiler fields — only trusted on the client AFTER `revealed` */
  title: string;
  artist: string;
  hasCover?: boolean;
  clipFromSec: number;
  clipSecs: number;
  startedAt: number;
  endsAt: number | null;
  /** set when a buzz pauses the clip — endsAt shifts by the paused window on resume */
  clipPausedAt?: number | null;
  /** how much of the clip had actually played when the buzz landed */
  clipPlayedMs?: number;
  revealed: boolean;
  /** teamId → locked answer */
  answers: Record<string, StageHitListAnswer>;
  /** server-stamped, latency-adjusted buzz log (buzzer/intros) */
  buzzes: { playerId: string; teamId: string; at: number }[];
  /** teamId currently holding answer rights (buzzer/intros) */
  buzzWinner?: string | null;
  /** deadline for the buzzed team's answer */
  buzzEndsAt?: number | null;
  /** teamId → lockout-until timestamp after a wrong buzz */
  lockouts: Record<string, number>;
  /** teamId → live (unlocked) typing echo for the TV's SONG/ARTIST fields */
  typing?: Record<string, { songGuess?: string; artistGuess?: string }>;
  /** Chart Rundown head-to-head: the team allowed to answer right now (two-team games) */
  duelTurn?: string | null;
  /** playerId → audience guess-along (players not on a team — no points) */
  crowdGuesses?: Record<string, StageHitListAnswer>;
  /** teamId → best-member sing-back accuracy 0–100, reported by the TV scorer */
  singScores?: Record<string, number>;
  /** multiple-choice: four titles (correct one included) — safe to share */
  choices?: string[];
  /** multiple-choice: index of the correct title — SERVER-ONLY, never in snapshots */
  correctIdx?: number;
  /** teamId → bought the public clue this round (costs them a scoring cut) */
  hints?: Record<string, true>;
  /** the public clue text once any team has bought it (year · genre · initials) */
  clue?: string;
  /** clue content before purchase — SERVER-ONLY, stripped from every snapshot */
  clueSecret?: string;
}

export interface StageHitListState {
  id: string;
  collectionId: string;
  collectionName: string;
  teams: StageHitListTeam[];
  /** cumulative audience tally across the game — songs correctly called by crowd members */
  crowd?: { hits: number; plays: number };
  rounds: StageHitListRound[];
  index: number;
  finished: boolean;
}

export interface StageCarouselState {
  songId: string | null;
  query: string;
  filter: 'all' | 'duets' | 'imported' | 'favorites';
  genre: string;
  decade: string;
  /** Active collections-shelf id — every surface narrows the picker to it */
  collection?: string | null;
  controlledBy: string | null;
  updatedAt: number;
}

export interface StageBattleOption {
  songId: string;
  title: string;
  artist: string;
  hasCover?: boolean;
}

export interface StageBattleVote {
  id: string;
  options: StageBattleOption[];
  /** voterId -> songId */
  votes: Record<string, string>;
  /** voterId -> display name */
  voterNames: Record<string, string>;
  endsAt: number;
  winnerSongId: string | null;
  tieBreak?: boolean;
  /** Optional linked tournament match */
  forMatchId?: string | null;
  singers?: StageActiveSinger[];
}

export interface StageTournamentSlot {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  micMode: StageMicMode;
}

export interface StageTournamentMatch {
  id: string;
  round: number;
  slot: number;
  p1: StageTournamentSlot | null;
  p2: StageTournamentSlot | null;
  songId?: string | null;
  songTitle?: string | null;
  score1?: number | null;
  score2?: number | null;
  winnerId: string | null;
  /** Equal totals — the winner was decided on accuracy, shown to guests */
  tieBreak?: boolean;
  status: 'pending' | 'ready' | 'playing' | 'done' | 'bye';
}

export interface StageTournament {
  id: string;
  name: string;
  rounds: StageTournamentMatch[][];
  activeMatchId: string | null;
  champion: StageTournamentSlot | null;
  createdAt: number;
}

export interface StageState {
  code: string;
  active: boolean;
  playStyle: StagePlayStyle;
  phase: StagePhase;
  introSeen: boolean;
  mode: StageMode;
  difficulty: StageDifficulty;
  settings: StageSettings;
  /** Feature capability contract — phones on older/relay hosts check this
   *  before rendering feature controls (tvTextScale, familyMode, player
   *  management…). Absent = old host = hide the new surface. */
  caps?: string[];
  modeVote: StageModeVote | null;
  players: StagePlayer[];
  carousel: StageCarouselState;
  playingSongId: string | null;
  activeSingers: StageActiveSinger[];
  countdownEndsAt: number | null;
  startedAt: number | null;
  paused: boolean;
  results: StageResults | null;
  roundNumber: number;
  battleVote: StageBattleVote | null;
  tournament: StageTournament | null;
  activeMiniGame: StageMiniGameKind | null;
  /** Pre-game lobby — everyone confirms ready before the mini-game starts. */
  minigameLobby: { kind: StageMiniGameKind; ready: Record<string, true>; hitlistPicks?: Record<string, string>; hitlistNames?: Record<string, string> } | null;
  trivia: StageTriviaState | null;
  /** The Hit List — team music-guessing over a collection */
  hitlist?: StageHitListState | null;
  /** Selector shelves — evaluated host-side, absent on old hosts */
  collections?: StageCollectionMeta[];
  awards: StageAwardsState | null;
  medley: StageMedleyState | null;
  finishLyric: StageMedleyState | null;
  uqLive: UqLiveState | null;
  songRecord: StageSongRecordHint | null;
  sessionSongCount: number;
  effectiveMaxPlayers: number;
  missions: StageMission[] | null;
  predictions: StagePredictions | null;
  /** Audience votes for the next mid-song surprise, by voter (Stage player) id */
  surpriseVotes: Record<string, StageSurpriseKind>;
  /** Scheduled surprises still to fire this song (crowd voting only while > 0) */
  surprisesLeft: number;
  /** The active song is a practice run — no session stats, records or awards */
  practice?: boolean;
  /** Resolved vocal mix for the current song (start-time override or settings default) */
  trackMode?: StageTrackMode;
  /** Host-called intermission — every screen shows a "back in N min" card until endsAt */
  intermission?: { endsAt: number } | null;
  /** VIP flagged the next sung song as the night's finale — its results sweep into the awards */
  lastSongTonight?: boolean;
  /** Audience skip votes for the current song, keyed by voter (player) id */
  skipVotes?: Record<string, true>;
  /** Snapshot-computed: votes required to force a skip (majority of non-singers, min 2) */
  skipVotesNeed?: number;
  /** Set when this state was restored after a host restart — clients may show
   *  a "welcome back" affordance; absent on normal sessions */
  hostRestartedAt?: number | null;
}

export interface SessionPlayerStats {
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  avatarFrame?: string;
  songsSung: number;
  totalScore: number;
  bestScore: number;
  firstScore: number | null;
  lastScore: number | null;
  bestAccuracy: number;
  totalGoldenScore: number;
  bestStreak: number;
  reactionsReceived: number;
}
