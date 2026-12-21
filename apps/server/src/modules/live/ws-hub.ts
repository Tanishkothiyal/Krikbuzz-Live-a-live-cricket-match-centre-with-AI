import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEMO_MATCH,
  MATCHES,
  type MatchEventEnvelope,
  type MatchSnapshot,
} from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import type { Logger } from '../../lib/logger';
import { matchChannel, type RealtimeBackend } from '../../realtime';
import { MatchService, commentaryToDTO } from '../matches/match.service';
import { buildBallEventFromRows } from './ball-event';
import { makeEvent } from './events';
import { isSlowConsumer, planReplayBalls } from './replay';

interface ClientState {
  id: string;
  ws: WebSocket;
  matchId: string;
  since: number | undefined;
  lastSentSeq: number;
  replaying: boolean;
  buffer: MatchEventEnvelope[];
  bufferIds: Set<string>;
  sentKeys: Set<string>;
  caughtUpBalls: number;
  caughtUpNotified: boolean;
  alive: boolean;
  closed: boolean;
  connectedAt: number;
}

export interface LiveHubOptions {
  matchService: MatchService;
  backend: RealtimeBackend;
  config: AppConfig;
  logger: Logger;
}

export interface LiveHubStats {
  clients: number;
  byMatch: Record<string, number>;
  kind: string;
}

/**
 * WebSocket fan-out for one or more API instances.
 *
 * Reconnect protocol (`/ws?matchId=demo&since=<lastSeq>`):
 *  1. The client is registered in "replaying" mode immediately, so live events
 *     from Redis are buffered first.
 *  2. Balls with seq > since are read from Postgres in ascending seq order and
 *     sent (with any ready commentary).
 *  3. The live buffer is flushed in seq order, gaps are filled from Postgres,
 *     and duplicates are dropped.
 *  4. `caught_up` carries the number of missed balls plus a fresh snapshot.
 * Subsequent events stream live. Without `since`, a `snapshot` is sent and
 * streaming starts from the next event.
 */
export class LiveHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<string, ClientState>();
  private readonly byMatch = new Map<string, Set<ClientState>>();
  private readonly unsubscribers: Array<() => Promise<void> | void> = [];
  private httpServer: HttpServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private attached = false;
  private closed = false;
  private readonly logger: Logger;

  constructor(private readonly options: LiveHubOptions) {
    this.logger = options.logger.child({ component: 'live-hub' });
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16 * 1024 });
  }

  async attach(httpServer: HttpServer): Promise<void> {
    if (this.attached) return;
    this.attached = true;
    this.httpServer = httpServer;
    httpServer.on('upgrade', this.handleUpgrade);
    for (const matchId of Object.keys(MATCHES)) {
      const unsubscribe = await this.options.backend.subscribe(matchChannel(matchId), (message) => {
        this.handleBackendMessage(matchId, message);
      });
      this.unsubscribers.push(unsubscribe);
    }
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.options.config.WS_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  getStats(): LiveHubStats {
    return {
      clients: this.clients.size,
      byMatch: Object.fromEntries([...this.byMatch.entries()].map(([m, set]) => [m, set.size])),
      kind: this.options.backend.kind,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.httpServer) this.httpServer.off('upgrade', this.handleUpgrade);
    for (const client of [...this.clients.values()]) {
      client.closed = true;
      try {
        client.ws.close(1001, 'Server shutting down');
      } catch {
        client.ws.terminate();
      }
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
      // Do not wait forever for peers that never complete the close handshake.
      setTimeout(() => {
        for (const client of this.clients.values()) client.ws.terminate();
        resolve();
      }, 250).unref?.();
    });
    for (const unsubscribe of this.unsubscribers) {
      try {
        await unsubscribe();
      } catch {
        // Ignore teardown errors.
      }
    }
    this.unsubscribers.length = 0;
    this.clients.clear();
    this.byMatch.clear();
  }

  private rejectUpgrade(socket: Duplex, status: number, message: string): void {
    const body = JSON.stringify({ error: { code: 'WS_REJECTED', message } });
    const statusText = status === 404 ? 'Not Found' : status === 400 ? 'Bad Request' : 'Error';
    socket.write(
      `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    socket.destroy();
  }

  private readonly handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      this.rejectUpgrade(socket, 400, 'Invalid URL');
      return;
    }
    if (url.pathname !== '/ws') {
      this.rejectUpgrade(socket, 404, 'WebSocket endpoint is /ws');
      return;
    }
    const matchId = url.searchParams.get('matchId') ?? DEMO_MATCH.id;
    if (!MATCHES[matchId]) {
      this.rejectUpgrade(socket, 404, 'Unknown match');
      return;
    }
    const sinceRaw = url.searchParams.get('since');
    let since: number | undefined;
    if (sinceRaw !== null && sinceRaw !== '') {
      if (!/^\d+$/.test(sinceRaw)) {
        this.rejectUpgrade(socket, 400, 'since must be a non-negative integer');
        return;
      }
      since = Number(sinceRaw);
      if (!Number.isSafeInteger(since)) {
        this.rejectUpgrade(socket, 400, 'since is too large');
        return;
      }
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.onConnection(ws, matchId, since);
    });
  };

  private onConnection(ws: WebSocket, matchId: string, since: number | undefined): void {
    const client: ClientState = {
      id: randomUUID(),
      ws,
      matchId,
      since,
      lastSentSeq: since ?? 0,
      replaying: true,
      buffer: [],
      bufferIds: new Set(),
      sentKeys: new Set(),
      caughtUpBalls: 0,
      caughtUpNotified: false,
      alive: true,
      closed: false,
      connectedAt: Date.now(),
    };
    this.clients.set(client.id, client);
    let set = this.byMatch.get(matchId);
    if (!set) {
      set = new Set();
      this.byMatch.set(matchId, set);
    }
    set.add(client);

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (data) => this.handleClientMessage(client, data));
    ws.on('close', () => this.cleanupClient(client));
    ws.on('error', () => this.cleanupClient(client));

    void this.beginCatchUp(client);
  }

  private cleanupClient(client: ClientState): void {
    if (!this.clients.has(client.id)) return;
    client.closed = true;
    this.clients.delete(client.id);
    const set = this.byMatch.get(client.matchId);
    if (set) {
      set.delete(client);
      if (set.size === 0) this.byMatch.delete(client.matchId);
    }
    client.buffer = [];
    client.bufferIds.clear();
  }

  private dropSlowClient(client: ClientState): void {
    if (client.closed) return;
    this.logger.warn('closing slow websocket client', {
      clientId: client.id,
      bufferedBytes: client.ws.bufferedAmount,
      limit: this.options.config.WS_MAX_BUFFERED_BYTES,
    });
    client.closed = true;
    this.clients.delete(client.id);
    const set = this.byMatch.get(client.matchId);
    if (set) {
      set.delete(client);
      if (set.size === 0) this.byMatch.delete(client.matchId);
    }
    try {
      client.ws.close(4008, 'Slow consumer');
    } catch {
      client.ws.terminate();
      return;
    }
    const timer = setTimeout(() => {
      if (client.ws.readyState !== WebSocket.CLOSED) client.ws.terminate();
    }, 250);
    timer.unref?.();
  }

  private sendEnvelope(client: ClientState, envelope: MatchEventEnvelope): boolean {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) return false;
    if (isSlowConsumer(client.ws.bufferedAmount, this.options.config.WS_MAX_BUFFERED_BYTES)) {
      this.dropSlowClient(client);
      return false;
    }
    try {
      client.ws.send(JSON.stringify(envelope));
      return true;
    } catch {
      this.cleanupClient(client);
      return false;
    }
  }

  private handleBackendMessage(matchId: string, raw: string): void {
    let envelope: MatchEventEnvelope;
    try {
      envelope = JSON.parse(raw) as MatchEventEnvelope;
    } catch {
      this.logger.warn('ignoring malformed event from realtime backend');
      return;
    }
    if (!envelope || typeof envelope.type !== 'string') return;
    const clients = this.byMatch.get(matchId);
    if (!clients) return;
    for (const client of [...clients]) {
      if (client.closed) continue;
      if (client.replaying) {
        this.bufferEvent(client, envelope);
      } else {
        this.sendEnvelope(client, envelope);
      }
    }
  }

  private bufferEvent(client: ClientState, envelope: MatchEventEnvelope): void {
    if (client.closed) return;
    if (client.buffer.length >= 5000) {
      this.dropSlowClient(client);
      return;
    }
    if (envelope.id && client.bufferIds.has(envelope.id)) return;
    client.buffer.push(envelope);
    client.bufferIds.add(envelope.id);
  }

  private handleClientMessage(client: ClientState, data: WebSocket.RawData): void {
    let parsed: { type?: string; t?: unknown };
    try {
      parsed = JSON.parse(data.toString()) as { type?: string; t?: unknown };
    } catch {
      return;
    }
    if (parsed.type === 'pong') {
      client.alive = true;
      return;
    }
    if (parsed.type === 'ping') {
      client.alive = true;
      this.sendEnvelope(
        client,
        makeEvent('pong', client.matchId, { t: parsed.t ?? null, serverTime: new Date().toISOString() }),
      );
    }
  }

  private async beginCatchUp(client: ClientState): Promise<void> {
    const { matchService, config } = this.options;
    const { matchId } = client;
    try {
      if (client.since !== undefined) {
        // 1. Subscribe + buffer first (already true), then replay missed balls from Postgres.
        const missed = await matchService.getBallsAfter(matchId, client.since);
        const allRows = await matchService.getAllBallsWithCommentary(matchId);
        for (const row of missed) {
          if (client.closed) return;
          const envelope = buildBallEventFromRows(row, allRows, DEMO_MATCH);
          if (!this.sendEnvelope(client, envelope)) return;
          client.lastSentSeq = Math.max(client.lastSentSeq, row.seq);
          client.sentKeys.add(`ball:${row.seq}`);
          client.caughtUpBalls += 1;
          const commentary = commentaryToDTO(row.commentary);
          if (commentary) {
            const key = `commentary:${row.seq}`;
            if (!client.sentKeys.has(key)) {
              this.sendEnvelope(client, makeEvent('commentary', matchId, commentary, row.seq));
              client.sentKeys.add(key);
            }
          }
        }
        // 2. Flush live events buffered during the database replay.
        await this.flushBuffer(client);
        if (client.closed) return;
        // 3. Freeze the caught-up snapshot. Events arriving during this fetch buffer.
        const snapshot = await matchService.getSnapshot(matchId);
        if (client.closed) return;
        // 4. Tell the client how many balls it missed and hand it a fresh snapshot.
        this.sendEnvelope(
          client,
          makeEvent('caught_up', matchId, {
            replayedBalls: client.caughtUpBalls,
            lastSeq: snapshot.lastSeq,
            snapshot,
          }),
        );
        client.caughtUpNotified = true;
        // 5. Flush events that arrived while the snapshot was being read; they
        //    are newer than the snapshot and must be applied after it.
        await this.flushBuffer(client);
        if (client.closed) return;
        client.replaying = false;
        client.sentKeys.clear();
        client.bufferIds.clear();
        return;
      }

      // Initial connection without `since`: snapshot first, then live.
      const snapshot: MatchSnapshot = await matchService.getSnapshot(matchId);
      if (client.closed) return;
      this.sendEnvelope(client, makeEvent('snapshot', matchId, { snapshot }));
      client.lastSentSeq = snapshot.lastSeq;
      await this.flushBuffer(client);
      if (client.closed) return;
      client.replaying = false;
      client.sentKeys.clear();
      client.bufferIds.clear();
    } catch (err) {
      this.logger.error('websocket catch-up failed', { error: (err as Error).message, matchId });
      if (!client.closed) {
        this.sendEnvelope(
          client,
          makeEvent('error', matchId, { code: 'REPLAY_FAILED', message: 'Could not catch up. Please reconnect.' }),
        );
        try {
          client.ws.close(1011, 'Catch-up failed');
        } catch {
          client.ws.terminate();
        }
        this.cleanupClient(client);
      }
    }
  }

  /**
   * Send every buffered event in order. Buffered ball events are merged with
   * any gaps fetched from Postgres; duplicate seqs are ignored. Non-ball events
   * are deduplicated by event id (commentary by seq).
   */
  private async flushBuffer(client: ClientState): Promise<void> {
    const { matchService } = this.options;
    while (!client.closed && client.buffer.length > 0) {
      const batch = client.buffer;
      client.buffer = [];
      client.bufferIds.clear();

      const ballBySeq = new Map<number, MatchEventEnvelope>();
      for (const event of batch) {
        if (event.type !== 'ball' || typeof event.seq !== 'number') continue;
        if (event.seq <= client.lastSentSeq) continue;
        if (!ballBySeq.has(event.seq)) ballBySeq.set(event.seq, event);
      }

      if (ballBySeq.size > 0) {
        const plan = planReplayBalls(client.lastSentSeq, [], [...ballBySeq.keys()]);
        const fetched = new Map<number, MatchEventEnvelope>();
        const fetchedCommentary: Array<{ seq: number; event: MatchEventEnvelope }> = [];
        if (plan.missingFromDb.length > 0) {
          const rows = await matchService.getBallsBySeqs(client.matchId, plan.missingFromDb);
          const allRows = await matchService.getAllBallsWithCommentary(client.matchId);
          for (const row of rows) {
            fetched.set(row.seq, buildBallEventFromRows(row, allRows, DEMO_MATCH));
            const commentary = commentaryToDTO(row.commentary);
            if (commentary) {
              fetchedCommentary.push({ seq: row.seq, event: makeEvent('commentary', client.matchId, commentary, row.seq) });
            }
          }
        }
        for (const seq of plan.ordered) {
          if (client.closed) return;
          if (seq <= client.lastSentSeq) continue;
          const envelope = ballBySeq.get(seq) ?? fetched.get(seq);
          if (!envelope) continue; // Missing row not available yet; a later event will close the gap.
          if (!this.sendEnvelope(client, envelope)) return;
          client.lastSentSeq = seq;
          client.sentKeys.add(`ball:${seq}`);
          if (!client.caughtUpNotified) client.caughtUpBalls += 1;
          for (const item of fetchedCommentary.filter((c) => c.seq === seq)) {
            const key = `commentary:${seq}`;
            if (!client.sentKeys.has(key)) {
              this.sendEnvelope(client, item.event);
              client.sentKeys.add(key);
            }
          }
        }
      }

      for (const event of batch) {
        if (client.closed) return;
        if (event.type === 'ball') continue;
        if (event.type === 'commentary' && typeof event.seq === 'number') {
          const key = `commentary:${event.seq}`;
          if (client.sentKeys.has(key)) continue;
          if (this.sendEnvelope(client, event)) client.sentKeys.add(key);
          continue;
        }
        if (client.sentKeys.has(event.id)) continue;
        if (this.sendEnvelope(client, event)) client.sentKeys.add(event.id);
      }
    }
  }

  private heartbeat(): void {
    for (const client of [...this.clients.values()]) {
      if (client.closed) continue;
      if (!client.alive) {
        this.logger.warn('terminating unresponsive websocket client', { clientId: client.id });
        client.ws.terminate();
        this.cleanupClient(client);
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        this.cleanupClient(client);
      }
    }
  }
}
