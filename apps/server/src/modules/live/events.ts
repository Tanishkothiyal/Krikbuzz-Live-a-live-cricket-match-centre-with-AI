import { randomUUID } from 'node:crypto';
import type { BallEventData, MatchEventEnvelope } from '@krikbuzz/shared';

export function makeEvent<T>(type: string, matchId: string, data: T, seq?: number): MatchEventEnvelope<T> {
  return {
    id: randomUUID(),
    type,
    matchId,
    ...(seq !== undefined ? { seq } : {}),
    ts: new Date().toISOString(),
    data,
  };
}

export type BallEventEnvelope = MatchEventEnvelope<BallEventData> &
  BallEventData['ball'] & {
    over: number;
    runs: number;
    score: BallEventData['score'];
    thisOver: BallEventData['thisOver'];
    activeWindow: BallEventData['activeWindow'];
    flags: BallEventData['flags'];
  };

/**
 * Ball events keep the full envelope (`{id,type,matchId,seq,ts,data}`) and also
 * expose the delivery fields at the root. That satisfies both clients that read
 * `message.data.ball` and simple contract consumers that read `message.seq`,
 * `message.runs`, `message.innings`, etc.
 */
export function makeBallEvent(matchId: string, data: BallEventData, seq: number): BallEventEnvelope {
  const base = makeEvent('ball', matchId, data, seq);
  return {
    ...base,
    ...data.ball,
    over: data.ball.overNo,
    runs: data.ball.totalRuns,
    score: data.score,
    thisOver: data.thisOver,
    activeWindow: data.activeWindow,
    flags: data.flags,
  };
}
