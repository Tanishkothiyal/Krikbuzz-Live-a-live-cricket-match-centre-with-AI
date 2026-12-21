import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import type { Logger } from '../lib/logger';
import type { RateLimitResult, RealtimeBackend } from './types';

const RENEW_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
`;

const RATE_LIMIT_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = window
  if oldest[2] then
    retry = window - (now - tonumber(oldest[2]))
  end
  if retry < 1 then retry = 1 end
  return {0, 0, math.ceil(retry)}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, limit - count - 1, 0}
`;

export interface RedisBackendOptions {
  url: string;
  keyPrefix?: string;
  logger?: Logger;
}

/**
 * Redis-backed pub/sub + locks + sliding-window rate limiting.
 * Uses one connection for commands and a dedicated subscriber connection.
 */
export class RedisRealtimeBackend implements RealtimeBackend {
  readonly kind = 'redis' as const;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private readonly handlers = new Map<string, Set<(message: string) => void>>();
  private readonly subscribed = new Set<string>();
  private readonly prefix: string;
  private readonly logger?: Logger;
  private closed = false;

  private constructor(options: RedisBackendOptions) {
    this.prefix = options.keyPrefix ?? 'krikbuzz';
    this.logger = options.logger;
    const common = {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: (times: number) => Math.min(250 * 2 ** Math.min(times, 5), 5000),
    };
    this.publisher = new Redis(options.url, common);
    this.subscriber = new Redis(options.url, common);
    this.publisher.on('error', (err) => this.logger?.warn('redis publisher error', { error: err.message }));
    this.subscriber.on('error', (err) => this.logger?.warn('redis subscriber error', { error: err.message }));
    this.subscriber.on('message', (channel: string, message: string) => {
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const handler of [...set]) {
        try {
          handler(message);
        } catch (err) {
          this.logger?.warn('redis subscriber handler failed', { error: (err as Error).message });
        }
      }
    });
  }

  static async create(options: RedisBackendOptions): Promise<RedisRealtimeBackend> {
    const backend = new RedisRealtimeBackend(options);
    await Promise.all([backend.publisher.connect(), backend.subscriber.connect()]);
    await backend.publisher.ping();
    return backend;
  }

  private lockKey(key: string): string {
    return `${this.prefix}:lock:${key}`;
  }

  private rateKey(key: string): string {
    return `${this.prefix}:rl:${key}`;
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.publisher.publish(channel, message);
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<() => Promise<void>> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
    }
    set.add(handler);
    if (!this.subscribed.has(channel)) {
      await this.subscriber.subscribe(channel);
      this.subscribed.add(channel);
    }
    return async () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(channel);
        this.subscribed.delete(channel);
        try {
          await this.subscriber.unsubscribe(channel);
        } catch {
          // Connection may already be closed.
        }
      }
    };
  }

  async acquireLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    const result = await this.publisher.set(this.lockKey(key), value, 'PX', ttlMs, 'NX');
    return result === 'OK';
  }

  async renewLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    const result = (await this.publisher.eval(RENEW_SCRIPT, 1, this.lockKey(key), value, String(ttlMs))) as number;
    return Number(result) === 1;
  }

  async releaseLock(key: string, value: string): Promise<void> {
    await this.publisher.eval(RELEASE_SCRIPT, 1, this.lockKey(key), value);
  }

  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const member = `${now}:${randomUUID()}`;
    const result = (await this.publisher.eval(
      RATE_LIMIT_SCRIPT,
      1,
      this.rateKey(key),
      String(now),
      String(windowMs),
      String(limit),
      member,
    )) as [number, number, number];
    return {
      allowed: Number(result[0]) === 1,
      remaining: Number(result[1]),
      retryAfterMs: Number(result[2]),
    };
  }

  async healthCheck(): Promise<boolean> {
    try {
      return (await this.publisher.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await Promise.allSettled([this.publisher.quit(), this.subscriber.quit()]);
    } catch {
      this.publisher.disconnect();
      this.subscriber.disconnect();
    }
  }
}
