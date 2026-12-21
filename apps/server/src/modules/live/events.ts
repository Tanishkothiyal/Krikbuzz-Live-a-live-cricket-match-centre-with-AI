import { randomUUID } from 'node:crypto';
import type { MatchEventEnvelope } from '@krikbuzz/shared';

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
