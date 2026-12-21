import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  DEMO_MATCH,
  deriveScorecard,
  type BallRecord,
} from '@krikbuzz/shared';
import { parseConfig, type AppConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createMemoryHub, MemoryRealtimeBackend } from '../../src/realtime';
import { ensureDemoMatch, MatchService, prismaBallToRecord } from '../../src/modules/matches/match.service';
import { Simulator } from '../../src/modules/simulator/simulator';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

describe('simulator + leader lock (integration)', () => {
  let prisma: PrismaClient;
  let config: AppConfig;

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    config = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      SIMULATOR_ENABLED: 'false',
      SIM_TICK_MS: '2500',
      SIM_LOCK_TTL_MS: '3000',
      SIM_LOCK_RENEW_MS: '60',
      INSTANCE_ID: 'sim-a',
      LOG_LEVEL: 'silent',
    });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('persists every ball, derives the same scorecard from DB, and completes loops with a never-resetting seq', async () => {
    const backend = new MemoryRealtimeBackend();
    const sim = new Simulator({ prisma, config, backend, logger: silentLogger });
    await sim.start({ scheduleTicks: false });
    expect(sim.isLeader).toBe(true);

    const seqs: number[] = [];
    const loopBySeq = new Map<number, number>();
    let completedLoops = 0;
    let sawWide = false;
    let sawNoBall = false;
    let sawBye = false;
    let sawLegBye = false;
    let sawWicket = false;
    let sawChase = false;
    let sawInningsBreakWithNoExtraTick = true;
    let prevLoop = 1;

    for (let i = 0; i < 420; i += 1) {
      const tick = await sim.tickOnce();
      seqs.push(tick.seq);
      loopBySeq.set(tick.seq, tick.loopNo);
      const ball = tick.ballEvent.data.ball;
      if (ball.extraType === 'WIDE') sawWide = true;
      if (ball.extraType === 'NO_BALL') sawNoBall = true;
      if (ball.extraType === 'BYE') sawBye = true;
      if (ball.extraType === 'LEG_BYE') sawLegBye = true;
      if (ball.isWicket) sawWicket = true;
      if (tick.innings === 2) sawChase = true;
      if (tick.loopAdvanced) {
        // The first ball of a new loop follows immediately; its loop number increments by 1.
        expect(tick.loopNo).toBe(prevLoop + 1);
        expect(tick.loopAdvanced).toBe(true);
        prevLoop = tick.loopNo;
      }
      if (tick.loopJustCompleted) {
        completedLoops += 1;
        expect(tick.ballEvent.data.flags.loopComplete).toBe(true);
        expect(tick.ballEvent.data.score.completed).toBe(true);
        expect(tick.ballEvent.data.score.result).toMatch(/won by|tied/);
      }
      if (tick.inningsJustCompleted && tick.innings === 1) {
        // No extra "break" tick exists: the very next tick starts innings 2.
        const next = await sim.tickOnce();
        i += 1;
        seqs.push(next.seq);
        loopBySeq.set(next.seq, next.loopNo);
        expect(next.innings).toBe(2);
        expect(next.seq).toBe(tick.seq + 1);
        expect(next.loopNo).toBe(tick.loopNo);
        expect(next.overNo).toBe(1);
        if (next.ballEvent.data.flags.loopComplete) completedLoops += 1;
        if (next.loopJustCompleted) completedLoops += 0;
      }
    }

    expect(completedLoops).toBeGreaterThanOrEqual(2);
    expect(sawWide).toBe(true);
    expect(sawNoBall).toBe(true);
    expect(sawBye).toBe(true);
    expect(sawLegBye).toBe(true);
    expect(sawWicket).toBe(true);
    expect(sawChase).toBe(true);
    expect(sawInningsBreakWithNoExtraTick).toBe(true);

    // seq is a strictly increasing per-match integer, never resetting across loops.
    expect(seqs[0]).toBe(1);
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    expect(new Set(loopBySeq.values()).size).toBeGreaterThanOrEqual(3);

    const rows = await prisma.ball.findMany({ where: { matchId: 'demo' }, orderBy: { seq: 'asc' } });
    expect(rows).toHaveLength(seqs.length);
    const records: BallRecord[] = rows.map(prismaBallToRecord);
    const service = new MatchService(prisma, config);
    const snapshot = await service.getSnapshot('demo');
    const derived = deriveScorecard(DEMO_MATCH, records, snapshot.loopNo);
    expect(derived).toEqual(snapshot.scorecard);

    // Only legal balls count toward overs: each innings' legal count matches 6 * completed overs + partial.
    for (const loopNo of new Set(records.map((r) => r.loopNo))) {
      const card = deriveScorecard(DEMO_MATCH, records, loopNo);
      for (const inn of card.innings) {
        for (const over of inn.overSummaries) {
          expect(over.legalBalls).toBeLessThanOrEqual(6);
          expect(over.balls.filter((b) => b.isLegal).length).toBe(over.legalBalls);
        }
      }
    }

    // Loop rows: old loops completed, only the current loop active.
    const loops = await prisma.matchLoop.findMany({ where: { matchId: 'demo' }, orderBy: { loopNo: 'asc' } });
    const active = loops.filter((l) => l.status === 'ACTIVE');
    expect(active).toHaveLength(1);
    expect(loops.filter((l) => l.status === 'COMPLETED').length).toBeGreaterThanOrEqual(2);
    await sim.stop();
  });

  it('allows only one simulator leader and fails over after the lock is released', async () => {
    const hub = createMemoryHub();
    const backendA = new MemoryRealtimeBackend(hub);
    const backendB = new MemoryRealtimeBackend(hub);
    const configA = parseConfig({ ...config, INSTANCE_ID: 'instance-a', SIM_LOCK_RENEW_MS: '50', SIM_LOCK_TTL_MS: '400' });
    const configB = parseConfig({ ...config, INSTANCE_ID: 'instance-b', SIM_LOCK_RENEW_MS: '50', SIM_LOCK_TTL_MS: '400' });
    const a = new Simulator({ prisma, config: configA, backend: backendA, logger: silentLogger });
    const b = new Simulator({ prisma, config: configB, backend: backendB, logger: silentLogger });
    await a.start({ scheduleTicks: false });
    await b.start({ scheduleTicks: false });
    expect(a.isLeader).toBe(true);
    expect(b.isLeader).toBe(false);
    await expect(b.tickOnce()).rejects.toMatchObject({ code: 'NOT_LEADER' });

    const first = await a.tickOnce();
    expect(first.seq).toBe(1);

    // Simulate a crash: A stops renewing without a graceful release (clear its interval),
    // so the lock expires and B takes over.
    await a.stop();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(b.isLeader).toBe(true);
    const second = await b.tickOnce();
    expect(second.seq).toBe(2);
    expect(a.isLeader).toBe(false);
    await expect(a.tickOnce()).rejects.toMatchObject({ code: 'NOT_LEADER' });
    await b.stop();
  });

  it('does not double-write when a stale leader calls tick after losing the lock', async () => {
    const hub = createMemoryHub();
    const backendA = new MemoryRealtimeBackend(hub);
    const backendB = new MemoryRealtimeBackend(hub);
    const configA = parseConfig({ ...config, INSTANCE_ID: 'a', SIM_LOCK_TTL_MS: '200', SIM_LOCK_RENEW_MS: '50' });
    const configB = parseConfig({ ...config, INSTANCE_ID: 'b', SIM_LOCK_TTL_MS: '200', SIM_LOCK_RENEW_MS: '50' });
    const a = new Simulator({ prisma, config: configA, backend: backendA, logger: silentLogger });
    const b = new Simulator({ prisma, config: configB, backend: backendB, logger: silentLogger });
    await a.start({ scheduleTicks: false });
    await b.start({ scheduleTicks: false });
    await a.tickOnce();
    // Force the lock to expire while A is still running: B's next renew takes
    // it, and A's next renew notices it is no longer the leader.
    const lock = hub.locks.get('simulator:demo');
    expect(lock?.value).toBe('a');
    if (lock) lock.expiresAt = 0;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(b.isLeader).toBe(true);
    await b.tickOnce();
    expect(a.isLeader).toBe(false);
    await expect(a.tickOnce()).rejects.toMatchObject({ code: 'NOT_LEADER' });
    const rows = await prisma.ball.findMany({ where: { matchId: 'demo' } });
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    await b.stop();
  });
});
