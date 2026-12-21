/** Cricket over helpers. Only legal deliveries count toward an over. */

export function isLegalDelivery(extraType: string): boolean {
  return extraType !== 'WIDE' && extraType !== 'NO_BALL';
}

/** 7 legal balls -> "1.1", 6 -> "1.0", 0 -> "0.0". */
export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.trunc(legalBalls));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

/** Overs as a decimal count (used for run rates, never for display). */
export function oversToDecimal(legalBalls: number): number {
  return Math.max(0, legalBalls) / 6;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return round2(runs / oversToDecimal(legalBalls));
}

export function requiredRunRate(runsNeeded: number, ballsRemaining: number): number | null {
  if (ballsRemaining <= 0) return null;
  return round2(runsNeeded / (ballsRemaining / 6));
}

/** Convert a legal-ball count to over.ball notation, e.g. 8 -> "1.2". */
export function ballsToOverNotation(legalBalls: number): string {
  return formatOvers(legalBalls);
}
