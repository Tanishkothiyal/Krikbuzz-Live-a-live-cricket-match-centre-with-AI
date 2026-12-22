import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { WebSocket } from 'ws';
import { MemoryRealtimeBackend, createMemoryHub } from '../../src/realtime';
import { ensureDemoMatch } from '../../src/modules/matches/match.service';
import { createKrikbuzzServer, type KrikbuzzServer } from '../../src/server';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';
import { TestWsClient } from '../helpers/ws-client';

describe('Phase 3 integration â€” WebSocket snapshot, live, reconnect replay, heartbeat & backpressure', () => {
  let prisma: PrismaClient;
  let server: KrikbuzzServer;
  let baseWsUrl: string;
  const openClients: TestWsClient[] = [];

  const connect = async (query: string, options?: { autoPong?: boolean }) => {
    const client = await TestWsClient.connect(`${baseWsUrl}?${query}`, options);
    openClients.push(client);
    return client;
  };

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    server = await createKrikbuzzServer({
      prisma,
      backend: new MemoryRealtimeBackend(createMemoryHub()),
      skipAdminSeed: true,
      simulator: { enabled: false },
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: getTestDatabaseUrl(),
        JWT_SECRET: 'test-secret-that-is-long-enough-123456',
        BCRYPT_ROUNDS: '4',
        SIMULATOR_ENABLED: 'false',
        SIM_TICK_MS: '2500',
        WS_HEARTBEAT_MS: '80',
        WS_MAX_BUFFERED_BYTES: '524288',
        LOG_LEVEL: 'silent',
        INSTANCE_ID: 'ws-test',
      },
    });
    const { wsUrl } = await server.listen(0, '127.0.0.1');
    baseWsUrl = wsUrl;
  });

  beforeEach(async () => {
    await server.simulator.stop();
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
    await server.simulator.start({ scheduleTicks: false });
  });

  afterEach(() => {
    for (const client of openClients.splice(0)) client.terminate();
  });

  afterAll(async () => {
    await server.close();
    await prisma.$disconnect();
  });

  it('sends a snapshot on a fresh connection, then streams live balls and answers ping', async () => {
    const client = await connect('matchId=demo');
    const snapshotEvent = await client.waitForType('snapshot');
    expect(snapshotEvent.matchId).toBe('demo');
    expect((snapshotEvent.data as { snapshot: { lastSeq: number; score: { runs: number } } }).snapshot.lastSeq).toBe(0);
    expect((snapshotEvent.data as { snapshot: { score: { runs: number } } }).snapshot.score.runs).toBe(0);

    const tick = await server.simulator.tickOnce();
    const ballEvent = await client.waitForBallSeq(1);
    expect(ballEvent.type).toBe('ball');
    expect(Number.isInteger(ballEvent.seq)).toBe(true);
    expect(ballEvent.seq).toBe(1);
    // Contract root fields are exposed alongside the nested envelope data.
    expect(ballEvent).toMatchObject({
      matchId: 'demo',
      innings: 1,
      over: 1,
      runs: tick.ballEvent.data.ball.totalRuns,
    });
    const data = ballEvent.data as {
      ball: { seq: number; summary: string; label: string };
      score: { runs: number; legalBalls: number; lastSeq: number };
      thisOver: unknown[];
      activeWindow: { overNo: number; ballsUntilLock: number } | null;
      flags: { overComplete: boolean };
    };
    expect(data.ball.seq).toBe(1);
    expect(data.ball.summary).toEqual(expect.any(String));
    expect(data.score.runs).toBe(tick.ballEvent.data.score.runs);
    expect(data.score.lastSeq).toBe(1);
    expect(data.thisOver).toHaveLength(1);
    expect(data.activeWindow).not.toBeNull();
    expect(data.flags.overComplete).toBe(false);

    client.sendJson({ type: 'ping', t: 123 });
    const pong = await client.waitForType('pong');
    expect((pong.data as { t: number }).t).toBe(123);
  });

  it('replays missed balls in seq order, then reports caught up and resumes live', async () => {
    await server.simulator.tickOnce();
    await server.simulator.tickOnce();
    await server.simulator.tickOnce();

    const client = await connect('matchId=demo&since=1');
    const caughtUp = await client.waitForType('caught_up');
    const ballMessages = client.messages.filter((m) => m.type === 'ball');
    expect(ballMessages.map((m) => m.seq)).toEqual([2, 3]);
    expect(client.messages.map((m) => m.type).at(-1)).toBe('caught_up');
    // Commentary is a separate async event carrying the same ball seq.
    const commentaryMessages = client.messages.filter((m) => m.type === 'commentary');
    for (const message of commentaryMessages) {
      expect([2, 3]).toContain(message.seq);
      expect((message.data as { seq: number }).seq).toBe(message.seq);
    }
    expect(new Set(commentaryMessages.map((m) => m.seq)).size).toBe(commentaryMessages.length);
    const data = caughtUp.data as {
      replayedBalls: number;
      lastSeq: number;
      snapshot: { lastSeq: number; score: { lastSeq: number } };
    };
    expect(data.replayedBalls).toBe(2);
    expect(data.lastSeq).toBe(3);
    expect(data.snapshot.lastSeq).toBe(3);
    expect(data.snapshot.score.lastSeq).toBe(3);

    // A new ball after catch-up arrives live, with no duplicates.
    await server.simulator.tickOnce();
    await client.waitForBallSeq(4);
    expect(client.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([2, 3, 4]);
  });

  it('buffers live balls that arrive during replay, flushes without duplicates and counts them as caught up', async () => {
    await server.simulator.tickOnce();
    await server.simulator.tickOnce();

    const original = server.matchService.getBallsAfter.bind(server.matchService);
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let queried!: () => void;
    const queryHappened = new Promise<void>((resolve) => {
      queried = resolve;
    });
    server.matchService.getBallsAfter = async (matchId, sinceSeq, limit) => {
      const rows = await original(matchId, sinceSeq, limit);
      queried();
      await gate;
      return rows;
    };

    const client = await connect('matchId=demo&since=1');
    await queryHappened;
    // This live ball is published while the replay is deliberately paused.
    const tick3 = await server.simulator.tickOnce();
    expect(tick3.seq).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 40));
    releaseGate();

    const caughtUp = await client.waitForType('caught_up');
    expect(client.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([2, 3]);
    const data = caughtUp.data as { replayedBalls: number; lastSeq: number };
    expect(data.replayedBalls).toBe(2);
    expect(data.lastSeq).toBe(3);
    expect(client.messages.map((m) => m.type).at(-1)).toBe('caught_up');
    const commentaryMessages = client.messages.filter((m) => m.type === 'commentary');
    expect(new Set(commentaryMessages.map((m) => m.seq)).size).toBe(commentaryMessages.length);
    for (const message of commentaryMessages) {
      expect([2, 3]).toContain(message.seq);
    }
    server.matchService.getBallsAfter = original;
  });

  it('reports caught up 0 balls when already current and sends no duplicate replay', async () => {
    await server.simulator.tickOnce();
    await server.simulator.tickOnce();
    const client = await connect('matchId=demo&since=2');
    const caughtUp = await client.waitForType('caught_up');
    expect((caughtUp.data as { replayedBalls: number }).replayedBalls).toBe(0);
    expect(client.messages.filter((m) => m.type === 'ball')).toHaveLength(0);
    await server.simulator.tickOnce();
    await client.waitForBallSeq(3);
    expect(client.messages.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([3]);
  });

  it('rejects invalid upgrades with 400/404', async () => {
    await expect(TestWsClient.connect(`${baseWsUrl}?matchId=unknown`)).rejects.toThrow(/404/);
    await expect(TestWsClient.connect(`${baseWsUrl}?matchId=demo&since=abc`)).rejects.toThrow(/400/);
    const noPath = baseWsUrl.replace('/ws', '/not-ws');
    await expect(TestWsClient.connect(`${noPath}?matchId=demo`)).rejects.toThrow(/404/);
  });

  it('terminates clients that stop answering heartbeats and keeps responsive ones connected', async () => {
    const unresponsive = await connect('matchId=demo', { autoPong: false });
    await unresponsive.waitForType('snapshot');
    const closeInfo = await unresponsive.waitForClose(1500);
    expect([1006, 1001, 1000]).toContain(closeInfo.code);

    const responsive = await connect('matchId=demo');
    await responsive.waitForType('snapshot');
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(responsive.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('drops a client whose outbound buffer exceeds the backpressure limit', async () => {
    const hub = server.hub as unknown as {
      sendEnvelope: (client: unknown, envelope: unknown) => boolean;
    };
    const close = vi.fn();
    const terminate = vi.fn();
    const send = vi.fn();
    const fakeClient = {
      id: 'slow-client',
      matchId: 'demo',
      closed: false,
      ws: {
        readyState: WebSocket.OPEN,
        bufferedAmount: server.config.WS_MAX_BUFFERED_BYTES + 1,
        close,
        terminate,
        send,
      },
    };
    const delivered = hub.sendEnvelope(fakeClient, {
      id: 'evt',
      type: 'pong',
      matchId: 'demo',
      ts: new Date().toISOString(),
      data: {},
    });
    expect(delivered).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(4008, 'Slow consumer');
  });
});
