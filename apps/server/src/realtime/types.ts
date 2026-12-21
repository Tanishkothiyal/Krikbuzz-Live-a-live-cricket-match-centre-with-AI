export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Small realtime primitives used by Krikbuzz: pub/sub fan-out, an expiring
 * leader lock and a sliding-window rate limiter. Redis implements this in
 * production; an in-memory implementation with identical semantics keeps unit
 * and contract tests fast and hermetic.
 */
export interface RealtimeBackend {
  readonly kind: 'redis' | 'memory';
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void> | void>;
  acquireLock(key: string, value: string, ttlMs: number): Promise<boolean>;
  renewLock(key: string, value: string, ttlMs: number): Promise<boolean>;
  releaseLock(key: string, value: string): Promise<void>;
  consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
  healthCheck(): Promise<boolean>;
  close(): Promise<void>;
}
