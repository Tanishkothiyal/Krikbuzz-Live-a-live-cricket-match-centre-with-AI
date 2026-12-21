import {
  buildScoreSummary,
  deriveScorecard,
  getActivePredictionWindow,
  toBallView,
  type BallEventData,
  type MatchDef,
  type MatchEventEnvelope,
} from '@krikbuzz/shared';
import type { PrismaBallWithCommentary } from '../matches/match.service';
import { prismaBallToRecord } from '../matches/match.service';
import { makeEvent } from './events';

/**
 * Rebuild the exact `ball` event payload for a stored delivery. Replay after a
 * reconnect needs the same shape live clients receive, including the compact
 * score header, this over and the prediction window at that moment.
 */
export function buildBallEventFromRows(
  row: PrismaBallWithCommentary,
  allRows: PrismaBallWithCommentary[],
  def: MatchDef,
): MatchEventEnvelope<BallEventData> {
  const records = allRows.map(prismaBallToRecord);
  const record = prismaBallToRecord(row);
  const upTo = records.filter((b) => b.loopNo === row.loopNo && b.seq <= row.seq);
  const scorecardAfter = deriveScorecard(def, upTo, row.loopNo);
  const innAfter = scorecardAfter.innings[row.innings === 2 ? 1 : 0];
  const lastOver = innAfter.overSummaries[innAfter.overSummaries.length - 1];
  const lastBallSeq = lastOver?.balls[lastOver.balls.length - 1]?.seq;
  const overEnded = Boolean(lastOver && lastOver.complete && lastBallSeq === row.seq);
  const isLastOfInnings = lastBallSeq === row.seq;
  const inningsJustCompleted = innAfter.status === 'COMPLETED' && isLastOfInnings;
  const loopJustCompleted = scorecardAfter.completed && isLastOfInnings && row.innings === 2;
  const data: BallEventData = {
    ball: toBallView(record, def),
    score: buildScoreSummary(def, scorecardAfter, row.seq),
    thisOver: innAfter.thisOver,
    activeWindow: getActivePredictionWindow(scorecardAfter),
    flags: {
      overComplete: overEnded,
      inningsComplete: inningsJustCompleted,
      loopComplete: loopJustCompleted,
      actualOverRuns: overEnded ? lastOver?.runs ?? null : null,
      completedOverNo: overEnded ? lastOver?.overNo ?? null : null,
    },
  };
  return makeEvent('ball', def.id, data, row.seq);
}
