import { describe, expect, it } from 'vitest';
import { DEMO_MATCH, getNextBallContext, deriveScorecard, isLegalDelivery, type NextBallContext } from '@krikbuzz/shared';
import { generateDelivery } from '../../src/modules/simulator/outcome';

const baseCtx: NextBallContext = {
  loopNo: 1,
  innings: 1,
  overNo: 1,
  deliveryNo: 1,
  legalBallsInOver: 0,
  strikerId: 'hh-01',
  nonStrikerId: 'hh-02',
  bowlerId: 'ss-07',
  wickets: 0,
  runs: 0,
  target: null,
  maxOvers: 6,
  maxWickets: 10,
  ballsRemainingInnings: 36,
  firstInningsRuns: null,
};

describe('deterministic delivery generator', () => {
  it('returns the same delivery for the same match, loop, seq and context', () => {
    const a = generateDelivery('demo', baseCtx, 42);
    const b = generateDelivery('demo', baseCtx, 42);
    const c = generateDelivery('demo', baseCtx, 43);
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
  });

  it('produces wides, no-balls, byes, leg byes, wickets, fours and sixes across many deliveries', () => {
    const seenExtras = new Set<string>();
    const seenRuns = new Set<number>();
    let wickets = 0;
    let runOutsOnNonStriker = 0;
    for (let seq = 1; seq <= 5000; seq += 1) {
      const out = generateDelivery('demo', baseCtx, seq);
      seenExtras.add(out.extraType);
      seenRuns.add(out.runsBat);
      if (out.isWicket) {
        wickets += 1;
        expect(isLegalDelivery(out.extraType)).toBe(true);
        expect(out.wicketType).not.toBeNull();
        expect(out.runsBat).toBe(0);
        expect([baseCtx.strikerId, baseCtx.nonStrikerId]).toContain(out.dismissedPlayerId);
        if (out.wicketType === 'RUN_OUT' && out.dismissedPlayerId === baseCtx.nonStrikerId) runOutsOnNonStriker += 1;
      }
      if (out.extraType === 'WIDE') {
        expect(out.extraRuns).toBe(1);
        expect(out.runsBat).toBe(0);
        expect(out.isWicket).toBe(false);
      }
      if (out.extraType === 'NO_BALL') {
        expect(out.extraRuns).toBe(1);
        expect(out.isWicket).toBe(false);
      }
      if (out.extraType === 'BYE' || out.extraType === 'LEG_BYE') {
        expect(out.runsBat).toBe(0);
        expect(out.extraRuns).toBeGreaterThanOrEqual(1);
        expect(out.extraRuns).toBeLessThanOrEqual(4);
        expect(out.isWicket).toBe(false);
      }
      if (out.extraType === 'NONE' && !out.isWicket) {
        expect([0, 1, 2, 3, 4, 6]).toContain(out.runsBat);
        expect(out.extraRuns).toBe(0);
      }
    }
    expect(seenExtras).toEqual(new Set(['NONE', 'WIDE', 'NO_BALL', 'BYE', 'LEG_BYE']));
    for (const run of [0, 1, 2, 3, 4, 6]) expect(seenRuns.has(run)).toBe(true);
    expect(wickets).toBeGreaterThan(200);
    expect(runOutsOnNonStriker).toBeGreaterThan(0);
  });

  it('works as the next-ball source for a derived scorecard', () => {
    const card = deriveScorecard(DEMO_MATCH, [], 1);
    const ctx = getNextBallContext(DEMO_MATCH, card)!;
    expect(ctx).toMatchObject({ strikerId: 'hh-01', nonStrikerId: 'hh-02', bowlerId: 'ss-07' });
    expect(generateDelivery('demo', ctx, 1).extraType).toBeDefined();
  });
});
