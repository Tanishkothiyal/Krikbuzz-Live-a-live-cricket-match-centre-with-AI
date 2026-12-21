/**
 * Exponential backoff with full jitter. `attempt` is 0-based: the first retry
 * waits a random time in [0, baseMs], the second in [0, 2 * baseMs], and so on
 * up to maxMs. Jitter avoids reconnect storms after a server restart.
 */
export function backoffDelay(
  attempt: number,
  baseMs = 500,
  maxMs = 15000,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, attempt);
  const ceiling = Math.min(maxMs, baseMs * 2 ** exponent);
  return Math.round(ceiling * random());
}
