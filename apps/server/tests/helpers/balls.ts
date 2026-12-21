import type { BallRecord } from '@krikbuzz/shared';

let seqCounter = 0;

/** Build a valid default delivery (dot ball) and override what a test needs. */
export function makeBall(overrides: Partial<BallRecord> = {}): BallRecord {
  seqCounter += 1;
  const seq = overrides.seq ?? seqCounter;
  return {
    seq,
    loopNo: 1,
    innings: 1,
    overNo: 1,
    deliveryNo: 1,
    legalBall: 1,
    strikerId: 'hh-01',
    nonStrikerId: 'hh-02',
    bowlerId: 'ss-07',
    runsBat: 0,
    extraRuns: 0,
    extraType: 'NONE',
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    ...overrides,
  };
}

export function resetBallSeq(): void {
  seqCounter = 0;
}

/** Build a whole innings from a compact list of run values / extras / wickets. */
export function buildInnings(
  innings: 1 | 2,
  specs: Array<Partial<BallRecord> & { runs?: number }>,
  startSeq = 1,
): BallRecord[] {
  const balls: BallRecord[] = [];
  let legalInOver = 0;
  let overNo = 1;
  let deliveryNo = 1;
  let seq = startSeq;
  const striker = innings === 1 ? 'hh-01' : 'ss-01';
  const nonStriker = innings === 1 ? 'hh-02' : 'ss-02';
  const bowler = innings === 1 ? 'ss-07' : 'hh-07';
  for (const spec of specs) {
    const { runs, ...rest } = spec;
    const extraType = rest.extraType ?? 'NONE';
    const legal = extraType !== 'WIDE' && extraType !== 'NO_BALL';
    const ball: BallRecord = {
      seq,
      loopNo: 1,
      innings,
      overNo,
      deliveryNo,
      legalBall: legal ? legalInOver + 1 : null,
      strikerId: rest.strikerId ?? striker,
      nonStrikerId: rest.nonStrikerId ?? nonStriker,
      bowlerId: rest.bowlerId ?? bowler,
      runsBat: runs ?? rest.runsBat ?? 0,
      extraRuns: rest.extraRuns ?? 0,
      extraType,
      isWicket: rest.isWicket ?? false,
      wicketType: rest.wicketType ?? null,
      dismissedPlayerId: rest.dismissedPlayerId ?? null,
    };
    balls.push(ball);
    seq += 1;
    deliveryNo += 1;
    if (legal) {
      legalInOver += 1;
      if (legalInOver === 6) {
        legalInOver = 0;
        overNo += 1;
        deliveryNo = 1;
      }
    }
  }
  return balls;
}
