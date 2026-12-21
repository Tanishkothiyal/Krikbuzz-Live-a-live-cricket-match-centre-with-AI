/**
 * Pure replay planner used while flushing the live buffer after a reconnect.
 *
 * Given the last sequence the client has and the ball sequence numbers that
 * arrived live while replay was running, it returns every sequence that must
 * be sent in ascending order, the sequences missing from both the database
 * replay and the buffer (they must be fetched from Postgres), and how many
 * duplicate buffered balls were ignored.
 */
export interface ReplayPlan {
  ordered: number[];
  missingFromDb: number[];
  duplicates: number;
}

export function planReplayBalls(
  lastSentSeq: number,
  dbSeqs: Iterable<number>,
  bufferedSeqs: number[],
): ReplayPlan {
  const dbSet = new Set<number>();
  let maxSeq = lastSentSeq;
  for (const seq of dbSeqs) {
    if (Number.isInteger(seq) && seq > lastSentSeq) {
      dbSet.add(seq);
      if (seq > maxSeq) maxSeq = seq;
    }
  }
  const bufferedSet = new Set<number>();
  let duplicates = 0;
  for (const seq of bufferedSeqs) {
    if (!Number.isInteger(seq) || seq <= lastSentSeq) continue;
    if (bufferedSet.has(seq)) {
      duplicates += 1;
      continue;
    }
    bufferedSet.add(seq);
    if (seq > maxSeq) maxSeq = seq;
  }
  const ordered: number[] = [];
  const missingFromDb: number[] = [];
  for (let seq = lastSentSeq + 1; seq <= maxSeq; seq += 1) {
    if (bufferedSet.has(seq)) {
      ordered.push(seq);
    } else if (dbSet.has(seq)) {
      ordered.push(seq);
    } else {
      ordered.push(seq);
      missingFromDb.push(seq);
    }
  }
  return { ordered, missingFromDb, duplicates };
}

/** A client is dropped once its outbound socket buffer exceeds the configured limit. */
export function isSlowConsumer(bufferedAmount: number, limitBytes: number): boolean {
  return bufferedAmount > limitBytes;
}

/** Exponential backoff with full jitter (used by the browser client too). */
export function backoffDelay(attempt: number, baseMs = 500, maxMs = 15000, random = Math.random): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(random() * exponential);
}
