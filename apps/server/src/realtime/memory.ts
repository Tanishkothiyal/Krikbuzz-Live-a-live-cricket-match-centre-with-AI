import type { RateLimitResult, RealtimeBackend } from './types';

interface LockEntry {
  value: string;
  expiresAt: number;
}

export interface MemoryHub {
  handlers: Map<string, Set<(message: string) => void>>;
  locks: Map<string, LockEntry>;
  rateLimits: Map<string, number[]>;
}

export function createMemoryHub(): MemoryHub {
  return { handlers: new Map(), locks: new Map(), rateLimits: new Map() };
}

/** In-process implementation of RealtimeBackend. Share one hub across instances. */
export class MemoryRealtimeBackend implements RealtimeBackend {
  readonly kind = 'memory' as const;

  constructor(private readonly hub: MemoryHub = createMemoryHub()) {}

  async publish(channel: string, message: string): Promise<void> {
    const handlers = this.hub.handlers.get(channel);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      queueMicrotask(() => {
        try {
          handler(message);
        } catch {
          // A broken subscriber must not take down the publisher.
        }
      });
    }
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<() => void> {
    let handlers = this.hub.handlers.get(channel);
    if (!handlers) {
      handlers = new Set();
      this.hub.handlers.set(channel, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers?.delete(handler);
      if (handlers && handlers.size === 0) this.hub.handlers.delete(channel);
    };
  }

  async acquireLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.hub.locks.get(key);
    if (existing && existing.expiresAt > now) return false;
    this.hub.locks.set(key, { value, expiresAt: now + ttlMs });
    return true;
  }

  async renewLock(key: string, value: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.hub.locks.get(key);
    if (!existing || existing.value !== value || existing.expiresAt <= now) return false;
    existing.expiresAt = now + ttlMs;
    return true;
  }

  async releaseLock(key: string, value: string): Promise<void> {
    const existing = this.hub.locks.get(key);
    if (existing && existing.value === value) this.hub.locks.delete(key);
  }

  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.hub.rateLimits.get(key) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= limit) {
      const oldest = timestamps[0] ?? now;
      this.hub.rateLimits.set(key, timestamps);
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, oldest + windowMs - now) };
    }
    timestamps.push(now);
    this.hub.rateLimits.set(key, timestamps);
    return { allowed: true, remaining: Math.max(0, limit - timestamps.length), retryAfterMs: 0 };
  }

  async healthCheck(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    // The hub may be shared by several instances; nothing to tear down here.
  }
}
