import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis';
import type { PrismaClient } from '@prisma/client';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { ensureDemoMatch } from '../../src/modules/matches/match.service';
import { RedisRealtimeBackend, matchChannel } from '../../src/realtime';
import { createKrikbuzzServer, type KrikbuzzServer } from '../../src/server';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

const REDIS_TEST_URL = process.env.REDIS_TEST_URL;

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Optional real-Redis integration check. Skipped unless REDIS_TEST_URL is set:
 *   REDIS_TEST_URL=redis://127.0.0.1:6379 npx vitest run tests/integration/redis.test.ts
 */
describe.skipIf(!REDIS_TEST_URL)('Redis backend — pub/sub and two-instance simulator leader failover', () => {
  const prefix = `krikbuzz-test-${Date.now()}`;
  const lockKey = `${prefix}:lock:simulator:demo`;
  let prismaA: PrismaClient;
  let prismaB: PrismaClient;
  let backendA: RedisRealtimeBackend;
  let backendB: RedisRealtimeBackend;
  let raw: Redis;
  let serverA: KrikbuzzServer;
  let serverB: KrikbuzzServer;

  function env(instanceId: string): Record<string, string> {
    return {
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      REDIS_URL: REDIS_TEST_URL!,
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: instanceId,
      SIMULATOR_ENABLED: 'true',
      SIM_TICK_MS: '2500',
      SIM_LOCK_TTL_MS: '700',
      SIM_LOCK_RENEW_MS: '150',
      LLM_PROVIDER: 'local',
    };
  }

  beforeAll(async () => {
    prismaA = createTestPrisma();
    prismaB = createTestPrisma();
    await Promise.all([prismaA.$connect(), prismaB.$connect()]);
    await resetDatabase(prismaA);
    await ensureDemoMatch(prismaA);

    raw = new Redis(REDIS_TEST_URL!, { maxRetriesPerRequest: 2 });
    backendA = await RedisRealtimeBackend.create({ url: REDIS_TEST_URL!, keyPrefix: prefix, logger: silentLogger });
    backendB = await RedisRealtimeBackend.create({ url: REDIS_TEST_URL!, keyPrefix: prefix, logger: silentLogger });
    serverA = await createKrikbuzzServer({
      prisma: prismaA,
      backend: backendA,
      env: env('redis-a'),
      skipAdminSeed: true,
      simulator: { enabled: true, scheduleTicks: false },
    });
    serverB = await createKrikbuzzServer({
      prisma: prismaB,
      backend: backendB,
      env: env('redis-b'),
      skipAdminSeed: true,
      simulator: { enabled: true, scheduleTicks: false },
    });
    await serverA.start();
    await serverB.start();
    await waitFor(() => serverA.simulator.isLeader !== serverB.simulator.isLeader);
  });

  afterAll(async () => {
    await serverA?.close().catch(() => {});
    await serverB?.close().catch(() => {});
    await backendA?.close().catch(() => {});
    await backendB?.close().catch(() => {});
    await raw?.del(lockKey).catch(() => {});
    await raw?.quit().catch(() => {});
    await prismaA?.$disconnect().catch(() => {});
    await prismaB?.$disconnect().catch(() => {});
  });

  it('elects exactly one simulator leader, renews the TTL and publishes events across instances', async () => {
    const leader = serverA.simulator.isLeader ? serverA : serverB;
    const follower = leader === serverA ? serverB : serverA;
    expect(leader.simulator.isLeader).toBe(true);
    expect(follower.simulator.isLeader).toBe(false);

    expect(await raw.get(lockKey)).toBe(leader.config.INSTANCE_ID);
    const initialPttl = await raw.pttl(lockKey);
    expect(initialPttl).toBeGreaterThan(0);
    expect(initialPttl).toBeLessThanOrEqual(700);

    // Renewal keeps the lock alive past its original 700 ms TTL.
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(leader.simulator.isLeader).toBe(true);
    expect(follower.simulator.isLeader).toBe(false);
    expect(await raw.pttl(lockKey)).toBeGreaterThan(0);

    // Only the leader can tick.
    const first = await leader.simulator.tickOnce();
    expect(first.seq).toBe(1);
    await expect(follower.simulator.tickOnce()).rejects.toMatchObject({ code: 'NOT_LEADER' });

    // Redis pub/sub fans a published event out to the other instance's backend.
    const received: string[] = [];
    const unsubscribe = await backendB.subscribe(matchChannel('demo'), (message) => received.push(message));
    await backendA.publish(matchChannel('demo'), JSON.stringify({ type: 'ball', seq: 99 }));
    await waitFor(() => received.some((message) => (JSON.parse(message) as { seq?: number }).seq === 99));
    const testEvent = received.map((message) => JSON.parse(message) as { type: string; seq?: number });
    expect(testEvent).toContainEqual({ type: 'ball', seq: 99 });
    await unsubscribe();

    // Simulate the lock holder crashing/fencing: the old process stops renewing
    // and the Redis key expires; the surviving instance acquires a fresh lock.
    await raw.set(lockKey, 'fenced-crashed-instance', 'PX', 5000);
    await leader.simulator.stop();
    await raw.pexpire(lockKey, 80);
    await waitFor(() => follower.simulator.isLeader === true);
    expect(follower.simulator.isLeader).toBe(true);
    expect(leader.simulator.isLeader).toBe(false);
    expect(await raw.get(lockKey)).toBe(follower.config.INSTANCE_ID);

    const second = await follower.simulator.tickOnce();
    expect(second.seq).toBe(2);
    await expect(leader.simulator.tickOnce()).rejects.toMatchObject({ code: 'NOT_LEADER' });

    const rows = await prismaA.ball.findMany({ where: { matchId: 'demo' }, orderBy: { seq: 'asc' } });
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
  });
});
