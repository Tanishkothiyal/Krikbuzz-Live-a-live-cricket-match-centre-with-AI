import { describe, expect, it } from 'vitest';
import {
  DEMO_MATCH,
  bucketForRuns,
  deriveScorecard,
  formatOvers,
  getActivePredictionWindow,
  getNextBallContext,
  isLegalDelivery,
  scorePrediction,
  type BallRecord,
} from '@krikbuzz/shared';
import { buildInnings, makeBall, resetBallSeq } from '../helpers/balls';

describe('overs helpers', () => {
  it('formats legal-ball counts as overs', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(36)).toBe('6.0');
  });

  it('only legal deliveries count toward an over', () => {
    expect(isLegalDelivery('NONE')).toBe(true);
    expect(isLegalDelivery('BYE')).toBe(true);
    expect(isLegalDelivery('LEG_BYE')).toBe(true);
    expect(isLegalDelivery('WIDE')).toBe(false);
    expect(isLegalDelivery('NO_BALL')).toBe(false);
  });
});

describe('pure scorecard derivation', () => {
  it('handles wides, no-balls, byes, leg byes, strike rotation and this-over tracking', () => {
    resetBallSeq();
    const balls: BallRecord[] = [
      makeBall({ seq: 1, extraType: 'WIDE', extraRuns: 1, deliveryNo: 1, legalBall: null }),
      makeBall({ seq: 2, extraType: 'NO_BALL', runsBat: 4, extraRuns: 1, deliveryNo: 2, legalBall: null }),
      makeBall({ seq: 3, deliveryNo: 3, legalBall: 1 }),
      makeBall({ seq: 4, runsBat: 1, deliveryNo: 4, legalBall: 2 }),
      makeBall({ seq: 5, extraType: 'BYE', extraRuns: 2, deliveryNo: 5, legalBall: 3 }),
      makeBall({ seq: 6, extraType: 'LEG_BYE', extraRuns: 1, deliveryNo: 6, legalBall: 4 }),
      makeBall({ seq: 7, runsBat: 4, deliveryNo: 7, legalBall: 5 }),
    ];
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    const inn = card.innings[0];
    expect(inn.runs).toBe(14);
    expect(inn.wickets).toBe(0);
    expect(inn.legalBalls).toBe(5);
    expect(inn.overs).toBe('0.5');
    expect(inn.runRate).toBe(16.8);
    expect(inn.extras).toEqual({ total: 5, wides: 1, noBalls: 1, byes: 2, legByes: 1 });
    const arjun = inn.batters.find((b) => b.playerId === 'hh-01')!;
    const kabir = inn.batters.find((b) => b.playerId === 'hh-02')!;
    expect(arjun).toMatchObject({ runs: 9, balls: 4, fours: 2, sixes: 0, strikeRate: 225 });
    expect(kabir).toMatchObject({ runs: 0, balls: 2, didBat: true });
    expect(inn.currentBatters.striker?.playerId).toBe('hh-01');
    expect(inn.currentBatters.nonStriker?.playerId).toBe('hh-02');
    const bowler = inn.bowlers.find((b) => b.playerId === 'ss-07')!;
    expect(bowler).toMatchObject({ balls: 5, runsConceded: 11, wickets: 0, overs: '0.5', wides: 1, noBalls: 1 });
    expect(inn.overSummaries).toHaveLength(1);
    expect(inn.overSummaries[0]).toMatchObject({ overNo: 1, runs: 14, legalBalls: 5, complete: false });
    expect(inn.overSummaries[0].balls.map((b) => b.label)).toEqual(['wd', 'nb+4', '•', '1', 'b2', 'lb1', '4']);
    expect(inn.thisOver).toHaveLength(7);
    expect(inn.lastOverNo).toBe(1);
    expect(inn.fow).toHaveLength(0);
  });

  it('ends an over only after six legal deliveries, even with extras', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, extraType: 'WIDE', extraRuns: 1 }),
      makeBall({ seq: 2, extraType: 'NO_BALL', extraRuns: 1 }),
      makeBall({ seq: 3 }),
      makeBall({ seq: 4 }),
      makeBall({ seq: 5 }),
      makeBall({ seq: 6 }),
      makeBall({ seq: 7 }),
      makeBall({ seq: 8 }),
    ];
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    const inn = card.innings[0];
    expect(inn.legalBalls).toBe(6);
    expect(inn.overs).toBe('1.0');
    expect(inn.runs).toBe(2);
    expect(inn.overSummaries).toHaveLength(1);
    expect(inn.overSummaries[0]).toMatchObject({ overNo: 1, legalBalls: 6, complete: true, runs: 2 });
    expect(inn.overSummaries[0].balls).toHaveLength(8);
    // Over ended: strike was swapped, so the next ball is over 2, ball 1.
    const next = getNextBallContext(DEMO_MATCH, card)!;
    expect(next).toMatchObject({ overNo: 2, deliveryNo: 1, legalBallsInOver: 0, bowlerId: 'ss-08' });
  });

  it('rotates strike on odd runs and at the end of an over, and brings in the next batter on a wicket', () => {
    resetBallSeq();
    const balls: BallRecord[] = [
      makeBall({ seq: 1, runsBat: 1, deliveryNo: 1, legalBall: 1 }), // Arjun 1 -> Kabir on strike
      makeBall({ seq: 2, isWicket: true, wicketType: 'BOWLED', dismissedPlayerId: 'hh-02', deliveryNo: 2, legalBall: 2 }), // Kabir b Caleb
      makeBall({ seq: 3, deliveryNo: 3, legalBall: 3 }), // Dev dot
      makeBall({ seq: 4, runsBat: 1, deliveryNo: 4, legalBall: 4 }), // Dev 1 -> Arjun on strike
      makeBall({ seq: 5, deliveryNo: 5, legalBall: 5 }), // Arjun dot
      makeBall({ seq: 6, runsBat: 1, deliveryNo: 6, legalBall: 6 }), // Arjun 1, end of over
    ];
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    const inn = card.innings[0];
    expect(inn.runs).toBe(3);
    expect(inn.wickets).toBe(1);
    expect(inn.legalBalls).toBe(6);
    expect(inn.fow).toHaveLength(1);
    expect(inn.fow[0]).toMatchObject({ wicketNo: 1, runs: 1, over: '0.2', batterId: 'hh-02', dismissal: 'b Caleb Moore' });
    const kabir = inn.batters.find((b) => b.playerId === 'hh-02')!;
    const dev = inn.batters.find((b) => b.playerId === 'hh-03')!;
    const arjun = inn.batters.find((b) => b.playerId === 'hh-01')!;
    expect(kabir).toMatchObject({ out: true, runs: 0, balls: 1 });
    expect(dev).toMatchObject({ didBat: true, runs: 1, balls: 2, out: false, dismissal: 'not out' });
    expect(arjun).toMatchObject({ runs: 2, balls: 3 });
    // After the end-of-over swap, Arjun is on strike for over 2.
    expect(inn.currentBatters.striker?.playerId).toBe('hh-01');
    expect(inn.currentBatters.nonStriker?.playerId).toBe('hh-03');
    const bowler = inn.bowlers.find((b) => b.playerId === 'ss-07')!;
    expect(bowler).toMatchObject({ balls: 6, runsConceded: 3, wickets: 1, overs: '1.0', maidens: 0, economy: 3 });
    expect(inn.overSummaries[0]).toMatchObject({ overNo: 1, runs: 3, wickets: 1, legalBalls: 6, complete: true });
    const next = getNextBallContext(DEMO_MATCH, card)!;
    expect(next).toMatchObject({
      innings: 1,
      overNo: 2,
      deliveryNo: 1,
      strikerId: 'hh-01',
      nonStrikerId: 'hh-03',
      bowlerId: 'ss-08',
    });
  });

  it('handles a non-striker run out without crediting the bowler', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1 }),
      makeBall({ seq: 2, isWicket: true, wicketType: 'RUN_OUT', dismissedPlayerId: 'hh-02', deliveryNo: 2, legalBall: 2 }),
      makeBall({ seq: 3, deliveryNo: 3, legalBall: 3 }),
    ];
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    const inn = card.innings[0];
    expect(inn.wickets).toBe(1);
    expect(inn.fow[0]).toMatchObject({ batterId: 'hh-02', dismissal: 'run out' });
    expect(inn.currentBatters.striker?.playerId).toBe('hh-01');
    expect(inn.currentBatters.nonStriker?.playerId).toBe('hh-03');
    expect(inn.bowlers[0].wickets).toBe(0);
  });

  it('credits a maiden when an over has no runs charged to the bowler', () => {
    const specs: Array<Partial<BallRecord>> = [
      ...Array.from({ length: 4 }, () => ({})),
      { extraType: 'BYE', extraRuns: 2 },
      {},
    ];
    const balls = buildInnings(1, specs);
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    const bowler = card.innings[0].bowlers[0];
    expect(bowler).toMatchObject({ balls: 6, runsConceded: 0, maidens: 1, economy: 0 });
    expect(card.innings[0].extras.byes).toBe(2);
    expect(card.innings[0].runs).toBe(2);
  });

  it('completes the first innings at six overs and sets a target for the chase', () => {
    const first = buildInnings(1, [{ runs: 6 }, ...Array.from({ length: 35 }, () => ({}))], 1);
    const second = buildInnings(2, [{ runs: 6 }, { runs: 1 }], 37);
    const card = deriveScorecard(DEMO_MATCH, [...first, ...second], 1);
    expect(card.innings[0]).toMatchObject({ status: 'COMPLETED', runs: 6, legalBalls: 36, overs: '6.0' });
    expect(card.innings[1]).toMatchObject({ status: 'COMPLETED', runs: 7, wickets: 0, legalBalls: 2, target: 7 });
    expect(card.completed).toBe(true);
    expect(card.result).toBe('Summit Strikers won by 10 wickets');
    expect(card.winnerTeamId).toBe('strikers');
    expect(card.lastSeq).toBe(38);
  });

  it('declares a tie when the chase finishes level after six overs', () => {
    const first = buildInnings(1, [{ runs: 6 }, ...Array.from({ length: 35 }, () => ({}))], 1);
    const second = buildInnings(2, [{ runs: 6 }, ...Array.from({ length: 35 }, () => ({}))], 37);
    const card = deriveScorecard(DEMO_MATCH, [...first, ...second], 1);
    expect(card.completed).toBe(true);
    expect(card.result).toBe('Match tied');
    expect(card.winnerTeamId).toBeNull();
    expect(card.innings[1].runs).toBe(6);
    expect(card.innings[1].legalBalls).toBe(36);
  });

  it('ignores balls from other loops and does not mutate its input', () => {
    const balls = [
      makeBall({ seq: 1, loopNo: 1, runsBat: 4 }),
      makeBall({ seq: 2, loopNo: 2, runsBat: 6 }),
    ];
    const snapshot = JSON.stringify(balls);
    const card = deriveScorecard(DEMO_MATCH, balls, 2);
    expect(card.loopNo).toBe(2);
    expect(card.innings[0].runs).toBe(6);
    expect(card.lastSeq).toBe(2);
    expect(JSON.stringify(balls)).toBe(snapshot);
  });

  it('derives the scorecard purely from ball data regardless of input order', () => {
    const balls = buildInnings(1, [{ runs: 4 }, { runs: 1 }, { extraType: 'WIDE', extraRuns: 1 }, { runs: 6 }]);
    const forward = deriveScorecard(DEMO_MATCH, balls, 1);
    const reversed = deriveScorecard(DEMO_MATCH, [...balls].reverse(), 1);
    expect(reversed).toEqual(forward);
    expect(forward.innings[0].runs).toBe(12);
    expect(forward.innings[0].legalBalls).toBe(3);
  });
});

describe('prediction window and buckets', () => {
  it('maps over runs to the three ordered buckets', () => {
    expect(bucketForRuns(0)).toBe('LOW');
    expect(bucketForRuns(5)).toBe('LOW');
    expect(bucketForRuns(6)).toBe('MID');
    expect(bucketForRuns(10)).toBe('MID');
    expect(bucketForRuns(11)).toBe('HIGH');
    expect(bucketForRuns(30)).toBe('HIGH');
  });

  it('awards 10 for exact, 3 for adjacent and 0 otherwise', () => {
    expect(scorePrediction('LOW', 4)).toMatchObject({ points: 10, outcome: 'EXACT', actualBucket: 'LOW' });
    expect(scorePrediction('MID', 5)).toMatchObject({ points: 3, outcome: 'ADJACENT', actualBucket: 'LOW' });
    expect(scorePrediction('MID', 11)).toMatchObject({ points: 3, outcome: 'ADJACENT', actualBucket: 'HIGH' });
    expect(scorePrediction('LOW', 11)).toMatchObject({ points: 0, outcome: 'MISS', actualBucket: 'HIGH' });
    expect(scorePrediction('HIGH', 10)).toMatchObject({ points: 3, outcome: 'ADJACENT', actualBucket: 'MID' });
  });

  it('opens on the next over and counts down in balls', () => {
    // Pre-game: target over 1, locks on the next ball.
    const empty = deriveScorecard(DEMO_MATCH, [], 1);
    expect(getActivePredictionWindow(empty)).toMatchObject({
      loopNo: 1,
      innings: 1,
      overNo: 1,
      ballsUntilLock: 0,
      phase: 'LOOP_START',
    });

    // One legal ball into over 1: predict over 2, five balls until lock.
    const over1 = deriveScorecard(DEMO_MATCH, [makeBall({ seq: 1 })], 1);
    expect(getActivePredictionWindow(over1)).toMatchObject({ innings: 1, overNo: 2, ballsUntilLock: 5 });

    // After 3 legal balls: over 2, three balls until lock.
    const over1b = deriveScorecard(DEMO_MATCH, [makeBall({ seq: 1 }), makeBall({ seq: 2 }), makeBall({ seq: 3 })], 1);
    expect(getActivePredictionWindow(over1b)).toMatchObject({ innings: 1, overNo: 2, ballsUntilLock: 3 });
  });

  it('crosses into the chase during over 6 of the first innings and rolls over after the loop', () => {
    // 5 complete overs + 1 legal ball of over 6.
    const balls = Array.from({ length: 31 }, (_, i) => makeBall({ seq: i + 1 }));
    const card = deriveScorecard(DEMO_MATCH, balls, 1);
    expect(getActivePredictionWindow(card)).toMatchObject({
      loopNo: 1,
      innings: 2,
      overNo: 1,
      ballsUntilLock: 5,
      phase: 'MID_OVER',
    });

    // Complete the match: tie 0-0 after 6 overs each.
    const full = [...balls.slice(0, 31), ...Array.from({ length: 5 }, (_, i) => makeBall({ seq: 32 + i })), ...Array.from({ length: 36 }, (_, i) => makeBall({ seq: 37 + i, innings: 2, strikerId: 'ss-01', nonStrikerId: 'ss-02', bowlerId: 'hh-07' }))];
    const complete = deriveScorecard(DEMO_MATCH, full, 1);
    expect(complete.completed).toBe(true);
    expect(getActivePredictionWindow(complete)).toMatchObject({
      loopNo: 2,
      innings: 1,
      overNo: 1,
      ballsUntilLock: 0,
      phase: 'LOOP_START',
    });
  });

  it('has no window during the final over of the chase', () => {
    const first = buildInnings(1, Array.from({ length: 36 }, () => ({})), 1);
    const second = buildInnings(2, Array.from({ length: 31 }, () => ({})), 37);
    const card = deriveScorecard(DEMO_MATCH, [...first, ...second], 1);
    expect(card.currentInningsNo).toBe(2);
    expect(getActivePredictionWindow(card)).toBeNull();
  });
});
