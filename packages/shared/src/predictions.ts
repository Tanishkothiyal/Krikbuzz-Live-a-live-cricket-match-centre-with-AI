import type {
  MatchPhase,
  MatchScorecard,
  PredictionBucket,
  PredictionOption,
  PredictionWindow,
} from './types';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['LOW', 'MID', 'HIGH'];

export const PREDICTION_OPTIONS: PredictionOption[] = [
  { bucket: 'LOW', label: '0-5', range: '0–5 runs', hint: 'Tight over' },
  { bucket: 'MID', label: '6-10', range: '6–10 runs', hint: 'Steady over' },
  { bucket: 'HIGH', label: '11+', range: '11+ runs', hint: 'Big over' },
];

/** Bucket values exposed by the public HTTP contract. */
export type ApiPredictionBucket = '0-5' | '6-10' | '11+';

export const API_PREDICTION_BUCKETS: ApiPredictionBucket[] = ['0-5', '6-10', '11+'];

const BUCKET_TO_API: Record<PredictionBucket, ApiPredictionBucket> = {
  LOW: '0-5',
  MID: '6-10',
  HIGH: '11+',
};

const API_TO_BUCKET: Record<ApiPredictionBucket, PredictionBucket> = {
  '0-5': 'LOW',
  '6-10': 'MID',
  '11+': 'HIGH',
};

export function toApiPredictionBucket(bucket: PredictionBucket): ApiPredictionBucket {
  return BUCKET_TO_API[bucket];
}

export function fromApiPredictionBucket(bucket: ApiPredictionBucket): PredictionBucket {
  return API_TO_BUCKET[bucket];
}

export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

/** Runs scored in an over (including extras) -> prediction bucket. */
export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return 'LOW';
  if (runs <= 10) return 'MID';
  return 'HIGH';
}

export interface PredictionScore {
  actualBucket: PredictionBucket;
  points: number;
  outcome: 'EXACT' | 'ADJACENT' | 'MISS';
}

/**
 * Pure scoring rule: exact bucket = 10, adjacent bucket = 3, otherwise 0.
 * Idempotency is enforced by the caller's status transition (LOCKED -> SCORED).
 */
export function scorePrediction(predicted: PredictionBucket, actualRuns: number): PredictionScore {
  const actualBucket = bucketForRuns(actualRuns);
  const diff = Math.abs(PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(actualBucket));
  if (diff === 0) return { actualBucket, points: POINTS_EXACT, outcome: 'EXACT' };
  if (diff === 1) return { actualBucket, points: POINTS_ADJACENT, outcome: 'ADJACENT' };
  return { actualBucket, points: 0, outcome: 'MISS' };
}

function phaseFor(innings: 1 | 2, overNo: number, ballsUntilLock: number): MatchPhase {
  if (ballsUntilLock > 0) return 'MID_OVER';
  if (overNo === 1) return innings === 1 ? 'LOOP_START' : 'INNINGS_BREAK';
  return 'OVER_BREAK';
}

function windowLabel(loopNo: number, innings: 1 | 2, overNo: number): string {
  return `Loop ${loopNo} · Innings ${innings} · Over ${overNo}`;
}

/**
 * The prediction window is always for the next over to be bowled. It opens as
 * soon as the previous over starts (or at an innings / loop boundary) and
 * closes when the target over's first ball is bowled.
 *
 * - During over 6 of innings 1 the target is innings 2, over 1.
 * - During the final over of innings 2 there is no next over in this loop.
 * - Once a loop is complete the window rolls to over 1 of the next loop; the
 *   simulator creates that loop and bowls its first ball on the next tick.
 * - If an innings ends early, the server voids predictions for the over that
 *   never happened (see simulator service).
 */
export function getActivePredictionWindow(scorecard: MatchScorecard): PredictionWindow | null {
  if (scorecard.completed) {
    return {
      loopNo: scorecard.loopNo + 1,
      innings: 1,
      overNo: 1,
      ballsUntilLock: 0,
      phase: 'LOOP_START',
      label: windowLabel(scorecard.loopNo + 1, 1, 1),
      options: PREDICTION_OPTIONS,
    };
  }
  const inningsNo = scorecard.currentInningsNo;
  const inn = scorecard.current;
  const maxOvers = scorecard.oversPerInnings;

  const make = (innings: 1 | 2, overNo: number, ballsUntilLock: number): PredictionWindow => ({
    loopNo: scorecard.loopNo,
    innings,
    overNo,
    ballsUntilLock,
    phase: phaseFor(innings, overNo, ballsUntilLock),
    label: windowLabel(scorecard.loopNo, innings, overNo),
    options: PREDICTION_OPTIONS,
  });

  if (inn.status === 'NOT_STARTED') {
    return make(inningsNo, 1, 0);
  }
  if (inn.status === 'COMPLETED') return null;

  const lastOver = inn.overSummaries[inn.overSummaries.length - 1];
  if (!lastOver) return null;
  const remaining = 6 - lastOver.legalBalls;

  if (lastOver.legalBalls < 6) {
    // Current over in progress. Predict the following over.
    if (inningsNo === 1 && lastOver.overNo === maxOvers) {
      // Over 6 of the first innings: the next over is the first of the chase.
      return make(2, 1, remaining);
    }
    if (lastOver.overNo < maxOvers) {
      return make(inningsNo, lastOver.overNo + 1, remaining);
    }
    // Final over of the chase in progress: loop ends with it.
    return null;
  }

  // Previous over just completed; the next over starts on the next delivery.
  if (lastOver.overNo < maxOvers) {
    return make(inningsNo, lastOver.overNo + 1, 0);
  }
  return null;
}
