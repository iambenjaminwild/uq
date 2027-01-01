/** Stage contract — the shared type surface between the uq host and every
 *  phone/controller client (uq web app AND uq-play's stage-shared package,
 *  which syncs this file verbatim). Keep it dependency-free: no imports, so
 *  the copy in uq-play compiles standalone. */

/** Feature capability contract broadcast in every state snapshot — phones
 *  gate feature controls on this so an old host (missing caps) degrades to
 *  hidden controls instead of silently no-oping. Bumped with the surface. */
export const STAGE_CAPS = [
  'trackMode',
  'censor',
  'tvTextScale',
  'singersAdd',
  'playerManage',
  'minigameLobby',
  'familyMode',
  'collections',
  'autoplay',
] as const;

export type StageCap = (typeof STAGE_CAPS)[number];

export type StagePhase = 'menu' | 'lobby' | 'intro' | 'mode-select' | 'minigame-pick' | 'minigame-lobby' | 'trivia' | 'hitlist' | 'select' | 'battle-vote' | 'bracket' | 'countdown' | 'singing' | 'results' | 'awards' | 'uqlive';
/** Vocal track mix while singing — instrumental/guide are mid/side vocal-reduce until stems land. */
export type StageTrackMode = 'original' | 'instrumental' | 'guide';
export type StageMode = 'karaoke' | 'duets' | 'duel' | 'battle' | 'minigames' | 'uqlive' | 'practice';
export type StageMiniGameKind = 'trivia' | 'pass-the-mic' | 'blind-bars' | 'finish-lyric' | 'medley' | 'hitlist';
export type StageDifficulty = 'easy' | 'medium' | 'hard';
export type StageMicMode = 'phone' | 'tv-1' | 'tv-2' | 'tv-3' | 'tv-4' | 'none';
export type StagePlayStyle = 'party' | 'manual';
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

export interface CareerBadge {
  id: string;
  icon: string;
  label: string;
  desc: string;
}

export type AvatarFrameId = 'none' | 'neon-pink' | 'cyber-cyan' | 'fire-ring' | 'gold-crown' | 'rainbow-star';

export interface AvatarFrameDef {
  id: AvatarFrameId;
  label: string;
  unlockHint: string;
}

export interface PlayerCareer {
  key: string;
  name: string;
  songsSung: number;
  totalScore: number;
  bestScore: number;
  bestSongTitle: string;
  bestStreak: number;
  totalGoldenScore: number;
  bestAccuracy: number;
  wins: number;
  recordsHeld: number;
  genreCounts: Record<string, number>;
  favoriteGenre: string;
  badgeIds: string[];
  unlockedFrames: AvatarFrameId[];
  avatarFrame: AvatarFrameId;
  lastPlayedAt: number;
}

export interface SongStageRecord {
  songId: string;
  title: string;
  artist: string;
  score: number;
  playerName: string;
  accuracy: number;
  maxStreak: number;
  date: number;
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
  clues?: { label: string; value: string }[];
  factDetail?: string;
  options: string[];
  correctIdx: number;
}

export interface StageTriviaAnswer {
  optionIdx: number;
  at: number;
  correct: boolean;
  points: number;
  guess?: string;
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
  /** When the auto-advance fires after reveal */
  revealEndsAt?: number | null;
  finished: boolean;
  answers: Record<string, StageTriviaAnswer>;
  scores: Record<string, StageTriviaScore>;
}

export type StageTriviaFormat = 'audio' | 'truefalse' | 'cover' | 'video' | 'spotle' | 'year';

export interface StageModeOptions {
  trivia: { rounds: number; secondsPerQuestion: number; formats: StageTriviaFormat[]; closeMissClip: boolean; backwardsAudio: boolean };
  passTheMic: { intervalSec: number; order: 'fixed' | 'random' };
  medley: { songs: number; sliceSec: number; filter: string };
  finishLyric: { everyNth: number; vocals: 'mute' | 'faint'; songs: number };
  blindBars: { difficulty: 'mild' | 'standard' | 'hardcore' };
  hitlist: { teamMode: 'solo' | 'pairs' | 'teams'; chartSongs: number; source: string; answerMode: 'type' | 'choice' };
  battle: { voteSecs: number; optionsPerVote: number; bracketSize: number };
  singing: { difficulty: StageDifficulty; autoRotate: boolean; noFail: boolean };
}

export interface StageSettings {
  modeOptions: StageModeOptions;
  narratorEnabled: boolean;
  narratorCaptions?: boolean;
  narratorVolume?: number;
  narratorSpeed?: number;
  /** What plays under Tony in the intro video */
  introSound?: 'bgm' | 'video' | 'muted' | 'library';
  showIntroTutorial: boolean;
  /** Cycle a "how it works" card in the lobby while players join */
  lobbyHowToEnabled?: boolean;
  modeVotingEnabled: boolean;
  micMonitorEnabled: boolean;
  micMonitorVolume: number;
  songPreviewEnabled: boolean;
  uiSfxEnabled?: boolean;
  partyAwardsEnabled: boolean;
  audienceTwistsEnabled: boolean;
  surprisesEnabled: boolean;
  surpriseKinds?: Record<StageSurpriseKind, boolean>;
  missionsEnabled: boolean;
  queueEngine?: 'auto' | 'stage' | 'usdx';
  /** Default vocal mix while singing (per-song override via stageStart; practice defaults to guide) */
  trackMode?: StageTrackMode;
  /** Audio censoring of masked '*' lyric syllables during singing */
  censorAudio?: 'off' | 'mute' | 'beep';
  crowdGamesEnabled?: boolean;
  maxPlayers: number;
  /** Streamer mode — obscures the lobby join code/QR on the TV */
  streamMode?: 'off' | 'blur' | 'hide';
  /** Kid/work parties: no photo avatars, joined-seat reactions only, typed
   *  trivia answers hidden on the TV until the reveal */
  safeMode?: boolean;
  /** Shake-to-cheer — motion/clap cheers feed the crowd energy meter */
  cheerEnabled?: boolean;
  /** Whole-TV UI scale for big rooms (1 / 1.15 / 1.3) */
  tvTextScale?: number;
  /** Family mode — composes safeMode + censor beep + instrumental mix;
   *  guarded settings can't be weakened until it's PIN-unlocked */
  familyMode?: boolean;
  /** Feature flags — disabled modes vanish from mode-select; /api/stage/mode 409s */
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
  connected?: boolean;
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
  judges?: { perfect: number; great: number; good: number; miss: number };
  rating: string;
  bonus?: number;
  mission?: StageMission | null;
  worstLines?: StageWorstLine[];
}

export type StageSurpriseKind = 'golden-rush' | 'lyrics-vanish' | 'blind' | 'speedup';
export type StageTwistKind = StageSurpriseKind | 'hype';

export interface StageTwistEvent {
  kind?: StageTwistKind;
  from?: string;
  durationMs?: number;
  surprise?: boolean;
  crowdPicked?: boolean;
  at?: number;
}

export interface StagePredictions {
  kind: 'winner' | 'overunder';
  line: number;
  locksAt: number;
  picks: { voterId: string; name: string; pick: string }[];
}

export interface StagePredictionResult {
  kind: 'winner' | 'overunder';
  line: number;
  outcome: string;
  outcomeLabel: string;
  winners: { voterId: string; name: string }[];
  total: number;
}

export interface StageMission {
  playerId: string;
  name: string;
  kind: 'golden' | 'accuracy' | 'streak' | 'score' | 'beat';
  text: string;
  target: number;
  rivalName?: string;
  bonus: number;
  done?: boolean;
}

export interface StageResults {
  /** This run was practice — private, no awards/records */
  practice?: boolean;
  songId: string;
  title: string;
  artist: string;
  difficulty: StageDifficulty;
  mode: StageMode;
  finishedAt: number;
  entries: StageResultEntry[];
  tournamentMatchId?: string | null;
  tournamentWinnerName?: string | null;
  tournamentChampionName?: string | null;
  recordBroken?: boolean;
  previousRecord?: StageSongRecordHint | null;
  prediction?: StagePredictionResult | null;
  /** Flagged final song of the night — TV sweeps into the awards */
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

/** Fixed lobby team shells — must match server/hitlist.ts makeTeamShells(). */
export const HITLIST_TEAMS = [
  { id: 'team-1', name: 'The Trebles', color: '#ec4899' },
  { id: 'team-2', name: 'Golden Ears', color: '#f59e0b' },
  { id: 'team-3', name: 'Chart Toppers', color: '#22d3ee' },
  { id: 'team-4', name: 'One-Hit Wonders', color: '#a3e635' },
] as const;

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
  choices?: string[];
  hints?: Record<string, true>;
  clue?: string;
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
  votes: Record<string, string>;
  voterNames: Record<string, string>;
  endsAt: number;
  winnerSongId: string | null;
  tieBreak?: boolean;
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
  tieBreak?: boolean;
  status: 'pending' | 'ready' | 'playing' | 'done' | 'bye';
}

export interface RelayJoinInfo {
  code: string;
  url: string | null;
  status: string;
}

export interface RelayStatus {
  enabled: boolean;
  status: 'idle' | 'off' | 'registering' | 'connecting' | 'online' | 'reconnecting' | 'error';
  code: string | null;
  joinUrl: string | null;
  expiresAt: number | null;
  url: string;
  hostName: string;
  players: number;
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
  /** Host feature contract — absent on older/relay hosts; gate new UI on it */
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
  activeMiniGame?: StageMiniGameKind | null;
  minigameLobby?: { kind: StageMiniGameKind; ready: Record<string, true>; hitlistPicks?: Record<string, string>; hitlistNames?: Record<string, string> } | null;
  trivia?: StageTriviaState | null;
  /** The Hit List — team music-guessing over a collection */
  hitlist?: StageHitListState | null;
  /** Selector shelves — evaluated host-side, empty/absent on old hosts */
  collections?: StageCollectionMeta[];
  awards?: StageAwardsState | null;
  medley?: StageMedleyState | null;
  finishLyric?: StageMedleyState | null;
  songRecord?: StageSongRecordHint | null;
  sessionSongCount?: number;
  effectiveMaxPlayers?: number;
  missions?: StageMission[] | null;
  predictions?: StagePredictions | null;
  surpriseVotes?: Record<string, StageSurpriseKind>;
  surprisesLeft?: number;
  /** Active song is a practice run */
  practice?: boolean;  uqLive: UqLiveState | null;
  /** Resolved vocal mix for the current song */
  trackMode?: StageTrackMode;
  /** Host-called intermission — every screen shows "back in N min" until endsAt */
  intermission?: { endsAt: number } | null;
  /** VIP flagged the next sung song as the night's finale */
  lastSongTonight?: boolean;
  /** Audience skip votes for the current song, keyed by voter id */
  skipVotes?: Record<string, true>;
  /** Votes required to force a skip (majority of non-singers, min 2) */
  skipVotesNeed?: number;
  /** Set when this state was restored after a host restart — clients may show
   *  a "welcome back" affordance; absent on normal sessions */
  hostRestartedAt?: number | null;
}
export type UqLiveScene = 'intro' | 'podiums' | 'wheel' | 'pick-song' | 'challenge' | 'finale-vote' | 'finale-sing' | 'finale-reveal' | 'champion' | 'ended';
export type UqLiveJackpotLevel = 'easy' | 'medium' | 'hard' | 'impossible';
export interface UqLiveConfig {
  length: 'short' | 'standard' | 'extended';
  startingPoints: number;
  lifelinesEnabled: boolean;
  audienceParticipation: boolean;
  jackpotChoice: 'crowd' | UqLiveJackpotLevel;
}
export interface UqLiveContestant {
  playerId: string;
  name: string;
  color: string;
  avatar?: string;
  avatarUrl?: string | null;
  points: number;
  turnPoints: number;
  doubled: boolean;
  lastDelta: number;
  lifelines: { audience: boolean; friend: boolean; fifty: boolean };
}
export interface UqLiveSegment { id: string; label: string; icon: string; color: string; weight: number }
export interface UqLiveWheel {
  state: 'idle' | 'armed' | 'spinning' | 'landed';
  spinnerId: string | null;
  segIdx: number;
  landAngle: number;
  power: number;
  spinEndsAt: number | null;
  lastLabel: string | null;
}
export interface UqLiveChallenge {
  kind: 'sing-off' | 'duel' | 'duet' | 'trivia' | 'minigame' | 'quickfire';
  contestants: string[];
  label: string;
}
export interface UqLiveQuickfire {
  id: string;
  prompt: string;
  options: string[];
  correctIdx: number;
  buzzerId: string | null;
  buzzerName: string | null;
  answerEndsAt: number | null;
  done: boolean;
  correct: boolean | null;
  hiddenIdxs: number[];
  audienceVotes: Record<string, number>;
  audienceHintIdx: number | null;
  friendId: string | null;
  friendEndsAt: number | null;
}
export interface UqLiveFinale {
  leaderId: string;
  votes: Record<string, UqLiveJackpotLevel>;
  voteEndsAt: number;
  target: { level: UqLiveJackpotLevel; acc: number; pts: number } | null;
  songId: string | null;
  result: 'won' | 'missed' | null;
  accuracy: number | null;
}
export interface UqLiveState {
  active: boolean;
  paused?: boolean;
  scene: UqLiveScene;
  config: UqLiveConfig;
  contestants: UqLiveContestant[];
  turnIndex: number;
  spinsLeft: number;
  spinsTotal: number;
  wheel: UqLiveWheel;
  segments: UqLiveSegment[];
  pendingPick: { kind: 'steal' | 'duel-target' | 'duet-partner'; chooserId: string } | null;
  challenge: UqLiveChallenge | null;
  quickfire: UqLiveQuickfire | null;
  finale: UqLiveFinale | null;
  championId: string | null;
  hostId: string | null;
  lastEvent: { id: number; text: string; tone: 'good' | 'bad' | 'neutral' | 'gold'; kind?: string; vars?: Record<string, string | number> } | null;
}
