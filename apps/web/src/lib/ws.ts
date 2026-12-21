import type { MatchEventEnvelope } from '@krikbuzz/shared';
import { backoffDelay } from './backoff';

export type SocketStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'closed';

export interface MatchSocketOptions {
  matchId: string;
  onEvent: (event: MatchEventEnvelope) => void;
  onStatus: (status: SocketStatus) => void;
  /** Optional override, e.g. wss://api.example.com (without /ws). */
  wsBase?: string;
}

export function resolveWsBase(): string {
  const configured = (import.meta.env.VITE_WS_URL as string | undefined)?.replace(/\/$/, '');
  if (configured) return configured.endsWith('/ws') ? configured.slice(0, -3) : configured;
  const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  if (apiBase) {
    const url = new URL(apiBase, window.location.origin);
    return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}`;
}

/**
 * Resilient browser WebSocket client.
 *
 * - Always reconnects with `since=<lastSeq>` so the server can replay missed
 *   balls from Postgres and flush anything that arrived during the replay.
 * - Uses exponential backoff with full jitter (never hammers a recovering host).
 * - Sends application-level pings and treats a missing pong as a dead socket.
 */
export class MatchSocket {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private status: SocketStatus = 'idle';
  private lastSeq = 0;

  constructor(private readonly options: MatchSocketOptions) {}

  connect(sinceSeq: number): void {
    this.stopped = false;
    this.lastSeq = Math.max(0, sinceSeq);
    this.attempt = 0;
    this.open();
  }

  /** Force a fresh connection from a known sequence (used when a gap is detected). */
  resync(fromSeq: number): void {
    if (this.stopped) return;
    this.lastSeq = Math.max(0, fromSeq);
    this.attempt = 0;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close();
      } catch {
        // Ignore close errors; we are reconnecting anyway.
      }
    }
    this.setStatus('reconnecting');
    this.scheduleReconnect();
  }

  close(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    }
    this.setStatus('closed');
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private buildUrl(): string {
    const base = this.options.wsBase ?? resolveWsBase();
    return `${base}/ws?matchId=${encodeURIComponent(this.options.matchId)}&since=${this.lastSeq}`;
  }

  private open(): void {
    if (this.stopped) return;
    if (this.status !== 'reconnecting') this.setStatus('connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.buildUrl());
    } catch {
      this.setStatus('reconnecting');
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let envelope: MatchEventEnvelope;
      try {
        envelope = JSON.parse(String(event.data)) as MatchEventEnvelope;
      } catch {
        return;
      }
      if (envelope.type === 'pong') {
        this.clearPongTimer();
        return;
      }
      if (envelope.type === 'ball' && typeof envelope.seq === 'number') {
        this.lastSeq = Math.max(this.lastSeq, envelope.seq);
      } else if (envelope.type === 'caught_up') {
        const data = envelope.data as { lastSeq?: number } | null;
        if (typeof data?.lastSeq === 'number') this.lastSeq = Math.max(this.lastSeq, data.lastSeq);
        this.setStatus('live');
      } else if (envelope.type === 'snapshot') {
        const data = envelope.data as { snapshot?: { lastSeq?: number } } | null;
        if (typeof data?.snapshot?.lastSeq === 'number') {
          this.lastSeq = Math.max(this.lastSeq, data.snapshot.lastSeq);
        }
        this.setStatus('live');
      }
      this.options.onEvent(envelope);
    };

    ws.onerror = () => {
      // The close handler runs next and owns reconnect scheduling.
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearHeartbeat();
      if (this.stopped) return;
      this.setStatus('reconnecting');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = backoffDelay(this.attempt, 500, 15000);
    this.attempt += 1;
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
      } catch {
        return;
      }
      if (this.pongTimer) return;
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        const stale = this.ws;
        if (stale && stale.readyState === WebSocket.OPEN) {
          try {
            stale.close();
          } catch {
            // onclose triggers reconnect.
          }
        }
      }, 8000);
    }, 20000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPongTimer(): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }
}
