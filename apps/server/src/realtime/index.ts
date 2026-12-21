export * from './types';
export * from './memory';
export * from './redis';

export const EVENT_CHANNEL_PREFIX = 'krikbuzz:match';
export const SIMULATOR_LOCK_KEY = 'simulator:demo';

export function matchChannel(matchId: string): string {
  return `${EVENT_CHANNEL_PREFIX}:${matchId}:events`;
}
