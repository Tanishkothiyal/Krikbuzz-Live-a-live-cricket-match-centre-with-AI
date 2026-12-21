import {
  DEMO_MATCH,
  buildScoreSummary,
  deriveScorecard,
  getActivePredictionWindow,
  toBallView,
  type BallRecord,
  type BallWithCommentary,
  type MatchSnapshot,
} from '@krikbuzz/shared';

/** Four legal balls in the first over: 4, 1, 6, 0. Total 11/0 after 0.4 overs. */
export function sampleBallRecords(): BallRecord[] {
  const base = {
    loopNo: 1,
    innings: 1 as const,
    overNo: 1,
    extraRuns: 0,
    extraType: 'NONE' as const,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
  };
  return [
    {
      ...base,
      seq: 1,
      deliveryNo: 1,
      legalBall: 1,
      strikerId: 'hh-01',
      nonStrikerId: 'hh-02',
      bowlerId: 'ss-07',
      runsBat: 4,
    },
    {
      ...base,
      seq: 2,
      deliveryNo: 2,
      legalBall: 2,
      strikerId: 'hh-01',
      nonStrikerId: 'hh-02',
      bowlerId: 'ss-07',
      runsBat: 1,
    },
    {
      ...base,
      seq: 3,
      deliveryNo: 3,
      legalBall: 3,
      strikerId: 'hh-02',
      nonStrikerId: 'hh-01',
      bowlerId: 'ss-07',
      runsBat: 6,
    },
    {
      ...base,
      seq: 4,
      deliveryNo: 4,
      legalBall: 4,
      strikerId: 'hh-02',
      nonStrikerId: 'hh-01',
      bowlerId: 'ss-07',
      runsBat: 0,
    },
  ];
}

export function buildTestMatch(): { snapshot: MatchSnapshot; recentBalls: BallWithCommentary[] } {
  const records = sampleBallRecords();
  const scorecard = deriveScorecard(DEMO_MATCH, records, 1);
  const score = buildScoreSummary(DEMO_MATCH, scorecard, records.length);
  const activeWindow = getActivePredictionWindow(scorecard);
  const recentBalls: BallWithCommentary[] = records
    .slice()
    .reverse()
    .map((record) => ({
      ball: toBallView(record, DEMO_MATCH),
      commentary: {
        seq: record.seq,
        loopNo: record.loopNo,
        text: `Commentary for delivery ${record.seq}.`,
        source: 'AI',
        status: 'READY',
      },
    }));
  const snapshot: MatchSnapshot = {
    matchId: DEMO_MATCH.id,
    match: {
      id: DEMO_MATCH.id,
      name: DEMO_MATCH.name,
      venue: DEMO_MATCH.venue,
      oversPerInnings: DEMO_MATCH.oversPerInnings,
      ballsPerOver: DEMO_MATCH.ballsPerOver,
      teamAId: DEMO_MATCH.teamAId,
      teamBId: DEMO_MATCH.teamBId,
    },
    loopNo: 1,
    lastSeq: records.length,
    scorecard,
    score,
    activeWindow,
    serverTime: new Date().toISOString(),
  };
  return { snapshot, recentBalls };
}
