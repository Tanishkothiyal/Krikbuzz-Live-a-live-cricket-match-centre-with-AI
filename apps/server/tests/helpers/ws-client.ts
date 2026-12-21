import WebSocket from 'ws';
import type { MatchEventEnvelope } from '@krikbuzz/shared';

type Predicate = (event: MatchEventEnvelope) => boolean;

export interface ConnectOptions {
  autoPong?: boolean;
  headers?: Record<string, string>;
}

/** Minimal test WebSocket client that records every event in arrival order. */
export class TestWsClient {
  readonly ws: WebSocket;
  readonly messages: MatchEventEnvelope[] = [];
  private readonly waiters = new Set<{ predicate: Predicate; resolve: (event: MatchEventEnvelope) => void }>();
  private closeInfo: { code: number; reason: string } | null = null;
  private readonly closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];
  private error: Error | null = null;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      let event: MatchEventEnvelope;
      try {
        event = JSON.parse(data.toString()) as MatchEventEnvelope;
      } catch {
        return;
      }
      this.messages.push(event);
      for (const waiter of [...this.waiters]) {
        if (waiter.predicate(event)) {
          this.waiters.delete(waiter);
          waiter.resolve(event);
        }
      }
    });
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const resolve of this.closeWaiters.splice(0)) resolve(this.closeInfo);
    });
    ws.on('error', (err) => {
      this.error = err;
    });
  }

  static async connect(url: string, options: ConnectOptions = {}): Promise<TestWsClient> {
    const ws = new WebSocket(url, {
      autoPong: options.autoPong ?? true,
      headers: options.headers,
    } as WebSocket.ClientOptions);
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        ws.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        ws.off('open', onOpen);
        reject(err);
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
    });
    return new TestWsClient(ws);
  }

  waitFor(predicate: Predicate, timeoutMs = 5000, fromIndex = 0): Promise<MatchEventEnvelope> {
    const existing = this.messages.slice(fromIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve: (event: MatchEventEnvelope) => {
          clearTimeout(timer);
          resolve(event);
        },
      };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(`Timed out waiting for WebSocket event. Received: ${this.messages.map((m) => m.type).join(', ')}`));
      }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  waitForType(type: string, timeoutMs = 5000, fromIndex = 0): Promise<MatchEventEnvelope> {
    return this.waitFor((event) => event.type === type, timeoutMs, fromIndex);
  }

  waitForBallSeq(seq: number, timeoutMs = 5000): Promise<MatchEventEnvelope> {
    return this.waitFor((event) => event.type === 'ball' && event.seq === seq, timeoutMs);
  }

  async waitForClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return this.closeInfo;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WebSocket close')), timeoutMs);
      this.closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  sendJson(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }

  terminate(): void {
    this.ws.terminate();
  }

  get lastError(): Error | null {
    return this.error;
  }
}
