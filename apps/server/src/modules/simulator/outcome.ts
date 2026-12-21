import type { ExtraType, NextBallContext, WicketType } from '@krikbuzz/shared';

export interface DeliveryOutcome {
  runsBat: number;
  extraRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissedPlayerId: string | null;
}

/** xmur3 string hash -> 32-bit seed. */
export function hashSeed(input: string): number {
  let h = 1779033703 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Small deterministic PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, weighted: Array<[T, number]>): T {
  const total = weighted.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = rng() * total;
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return weighted[weighted.length - 1][0];
}

const WICKET_WEIGHTS: Array<[WicketType, number]> = [
  ['BOWLED', 24],
  ['CAUGHT', 44],
  ['LBW', 12],
  ['STUMPED', 6],
  ['RUN_OUT', 7],
  ['HIT_WICKET', 7],
];

const LEGAL_RUN_WEIGHTS: Array<[number, number]> = [
  [0, 32],
  [1, 31],
  [2, 11],
  [3, 2],
  [4, 12],
  [6, 4],
];

const NO_BALL_RUN_WEIGHTS: Array<[number, number]> = [
  [0, 35],
  [1, 30],
  [2, 15],
  [4, 12],
  [6, 8],
];

const BYE_RUN_WEIGHTS: Array<[number, number]> = [
  [1, 50],
  [2, 25],
  [3, 10],
  [4, 15],
];

/**
 * Deterministic delivery generator. The same (matchId, loopNo, seq, context)
 * always yields the same ball, so a new leader can safely retry a tick after a
 * crash without inventing a different outcome.
 */
export function generateDelivery(matchId: string, ctx: NextBallContext, seq: number): DeliveryOutcome {
  const rng = mulberry32(hashSeed(`${matchId}:${ctx.loopNo}:${seq}`));

  // Extra type: ~88.5% legal, 5% wide, 2.5% no-ball, 1.5% bye, 2.5% leg bye.
  const extraRoll = rng() * 100;
  if (extraRoll < 5) {
    return { runsBat: 0, extraRuns: 1, extraType: 'WIDE', isWicket: false, wicketType: null, dismissedPlayerId: null };
  }
  if (extraRoll < 7.5) {
    const runsBat = pick(rng, NO_BALL_RUN_WEIGHTS);
    return {
      runsBat,
      extraRuns: 1,
      extraType: 'NO_BALL',
      isWicket: false,
      wicketType: null,
      dismissedPlayerId: null,
    };
  }
  if (extraRoll < 9) {
    return {
      runsBat: 0,
      extraRuns: pick(rng, BYE_RUN_WEIGHTS),
      extraType: 'BYE',
      isWicket: false,
      wicketType: null,
      dismissedPlayerId: null,
    };
  }
  if (extraRoll < 11.5) {
    return {
      runsBat: 0,
      extraRuns: pick(rng, BYE_RUN_WEIGHTS),
      extraType: 'LEG_BYE',
      isWicket: false,
      wicketType: null,
      dismissedPlayerId: null,
    };
  }

  // Legal delivery: 8% wicket, otherwise 0/1/2/3/4/6.
  const legalRoll = rng() * 100;
  if (legalRoll < 8) {
    const wicketType = pick(rng, WICKET_WEIGHTS);
    let dismissedPlayerId = ctx.strikerId;
    if (wicketType === 'RUN_OUT' && rng() < 0.3) dismissedPlayerId = ctx.nonStrikerId;
    return {
      runsBat: 0,
      extraRuns: 0,
      extraType: 'NONE',
      isWicket: true,
      wicketType,
      dismissedPlayerId,
    };
  }
  const runsBat = pick(rng, LEGAL_RUN_WEIGHTS);
  return {
    runsBat,
    extraRuns: 0,
    extraType: 'NONE',
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
  };
}
