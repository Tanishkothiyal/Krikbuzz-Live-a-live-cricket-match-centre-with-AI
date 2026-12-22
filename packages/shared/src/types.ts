import type { TeamId } from './demo-data';

export type ExtraType = 'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';

export type WicketType = 'BOWLED' | 'CAUGHT' | 'LBW' | 'STUMPED' | 'RUN_OUT' | 'HIT_WICKET';

export type PredictionBucket = 'LOW' | 'MID' | 'HIGH';

export type PredictionStatus = 'OPEN' | 'LOCKED' | 'SCORED' | 'VOID';

export type BallTone = 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';

export type InningsStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';

export type MatchPhase = 'PRE_GAME' | 'MID_OVER' | 'OVER_BREAK' | 'INNINGS_BREAK' | 'LOOP_START';

/** Raw delivery as stored in Postgres. The first 16 fields are persisted. */
export interface BallRecord {
  seq: number;
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  deliveryNo: number;
  legalBall: number | null;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  runsBat: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissedPlayerId: string | null;
  createdAt?: string;
}

/** Enriched delivery sent to clients and used by the live feed. */
export interface BallView extends BallRecord {
  battingTeamId: TeamId;
  bowlingTeamId: TeamId;
  strikerName: string;
  nonStrikerName: string;
  bowlerName: string;
  dismissedPlayerName: string | null;
  isLegal: boolean;
  totalRuns: number;
  label: string;
  tone: BallTone;
  summary: string;
  overLabel: string;
}

export interface BatterCard {
  playerId: string;
  name: string;
  shortName: string;
  battingOrder: number;
  didBat: boolean;
  atCrease: boolean;
  out: boolean;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  dismissal: string;
  dismissedBy: string | null;
}

export interface BowlerCard {
  playerId: string;
  name: string;
  shortName: string;
  balls: number;
  overs: string;
  maidens: number;
  runsConceded: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
  isCurrent: boolean;
}

export interface Extras {
  total: number;
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
}

export interface FallOfWicket {
  wicketNo: number;
  runs: number;
  legalBalls: number;
  over: string;
  batterId: string;
  batterName: string;
  dismissal: string;
}

export interface Partnership {
  runs: number;
  balls: number;
  batterIds: string[];
  unbroken: boolean;
}

export interface OverSummary {
  overNo: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
  bowlerId: string;
  balls: BallView[];
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeamId: TeamId;
  bowlingTeamId: TeamId;
  status: InningsStatus;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  batters: BatterCard[];
  bowlers: BowlerCard[];
  extras: Extras;
  fow: FallOfWicket[];
  overSummaries: OverSummary[];
  thisOver: BallView[];
  lastOverNo: number;
  currentBatters: { striker: BatterCard | null; nonStriker: BatterCard | null };
  currentBowler: BowlerCard | null;
  partnerships: Partnership[];
  boundaryCount: { fours: number; sixes: number };
  dotBalls: number;
  result: string | null;
  winnerTeamId: TeamId | null;
}

export interface MatchScorecard {
  matchId: string;
  loopNo: number;
  oversPerInnings: number;
  innings: [InningsScorecard, InningsScorecard];
  currentInningsNo: 1 | 2;
  current: InningsScorecard;
  completed: boolean;
  result: string | null;
  winnerTeamId: TeamId | null;
  lastSeq: number;
}

export interface TeamInfo {
  id: TeamId;
  name: string;
  shortName: string;
  code: string;
  color: string;
}

export interface InningsBrief {
  innings: 1 | 2;
  battingTeamId: TeamId;
  bowlingTeamId: TeamId;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  completed: boolean;
  runRate: number;
}

export interface ScoreSummary {
  matchId: string;
  loopNo: number;
  inningsNo: 1 | 2;
  battingTeam: TeamInfo;
  bowlingTeam: TeamInfo;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  crr: number;
  rrr: number | null;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  status: InningsStatus;
  result: string | null;
  completed: boolean;
  striker: BatterCard | null;
  nonStriker: BatterCard | null;
  bowler: BowlerCard | null;
  thisOver: BallView[];
  inningsScores: InningsBrief[];
  lastSeq: number;
}

export interface PredictionOption {
  bucket: PredictionBucket;
  label: string;
  range: string;
  hint: string;
}

export interface PredictionWindow {
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  /** Legal balls left in the over before the target over begins. 0 = locks on the next ball. */
  ballsUntilLock: number;
  phase: MatchPhase;
  label: string;
  options: PredictionOption[];
}

export interface MatchSnapshot {
  matchId: string;
  match: {
    id: string;
    name: string;
    venue: string;
    oversPerInnings: number;
    ballsPerOver: number;
    teamAId: TeamId;
    teamBId: TeamId;
  };
  loopNo: number;
  lastSeq: number;
  scorecard: MatchScorecard;
  score: ScoreSummary;
  activeWindow: PredictionWindow | null;
  serverTime: string;
}

export interface CommentaryDTO {
  seq: number;
  loopNo: number;
  text: string;
  source: 'AI' | 'TEMPLATE';
  status: 'PENDING' | 'READY' | 'FAILED';
}

export interface BallWithCommentary {
  ball: BallView;
  commentary: CommentaryDTO | null;
}

export interface BallEventData {
  ball: BallView;
  score: ScoreSummary;
  thisOver: BallView[];
  activeWindow: PredictionWindow | null;
  flags: {
    overComplete: boolean;
    inningsComplete: boolean;
    loopComplete: boolean;
    actualOverRuns: number | null;
    completedOverNo: number | null;
  };
}

export interface MatchEventEnvelope<T = unknown> {
  id: string;
  type: string;
  matchId: string;
  seq?: number;
  ts: string;
  data: T;
}

export interface PredictionDTO {
  id: string;
  userId: string;
  matchId: string;
  loopNo: number;
  innings: number;
  overNo: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  lockedAt: string | null;
  points: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface PredictionResultDTO {
  predictionId: string;
  loopNo: number;
  innings: number;
  overNo: number;
  bucket: PredictionBucket;
  actualRuns: number;
  actualBucket: PredictionBucket;
  points: number;
  outcome: 'EXACT' | 'ADJACENT' | 'MISS' | 'VOID';
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  username: string;
  points: number;
  exact: number;
  adjacent: number;
  missed: number;
  scored: number;
}

export interface PredictionWindowResponse {
  window: PredictionWindow | null;
  myPrediction: PredictionDTO | null;
  lastResult: PredictionResultDTO | null;
  leaderboard: {
    top: LeaderboardRow[];
    me: LeaderboardRow | null;
  };
  serverTime: string;
}

export interface ChatMessageDTO {
  id: string;
  matchId: string;
  userId: string;
  username: string;
  /** Display-name alias returned by the account endpoints. */
  name?: string;
  body: string;
  /** Contract alias for the message text. */
  text?: string;
  createdAt: string;
}

export interface AskResponse {
  kind: 'answer' | 'refusal';
  answer: string;
  query: string | null;
  data: unknown | null;
  grounded: boolean;
  source: 'ai' | 'local';
  reason?: 'UNANSWERABLE' | 'NO_DATA' | 'UNGROUNDED' | 'LLM_UNAVAILABLE';
}

export interface InningsSummaryDTO {
  loopNo: number;
  innings: 1 | 2;
  completed: boolean;
  summary: string;
  highlights: string[];
  stats: Record<string, unknown>;
  source: 'AI' | 'TEMPLATE';
}

export interface PublicUser {
  id: string;
  email: string;
  username: string;
  name?: string;
  role: 'FAN' | 'ADMIN';
  createdAt: string;
}
