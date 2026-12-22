import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  bucketForRuns,
  scorePrediction,
  toApiPredictionBucket,
  type PredictionBucket,
} from '@krikbuzz/shared';
import { createApp } from '../../src/app';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createAuthMiddleware } from '../../src/middleware/auth';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ensureDemoMatch, MatchService } from '../../src/modules/matches/match.service';
import { PredictionService } from '../../src/modules/predictions/prediction.service';
import { Simulator } from '../../src/modules/simulator/simulator';
import { MemoryRealtimeBackend } from '../../src/realtime';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

interface TestFan {
  token: string;
  user: { id: string; username: string };
}

describe('Phase 5 contract — predictions, locking, scoring & leaderboard', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let simulator: Simulator;

  async function signupFan(email: string, username: string): Promise<TestFan> {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email, username, password: 'password123' })
      .expect(201);
    return { token: res.body.token, user: res.body.user };
  }

  function submitPick(
    fan: TestFan,
    overNo: number,
    bucket: PredictionBucket,
    innings: 1 | 2 = 1,
    extra: Record<string, unknown> = {},
  ) {
    return request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings, over: overNo, bucket: toApiPredictionBucket(bucket), ...extra });
  }

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    const config = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      SIMULATOR_ENABLED: 'false',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: 'test-api',
    });
    const auth = new AuthService(prisma, config, silentLogger);
    const authMiddleware = createAuthMiddleware(auth);
    const matchService = new MatchService(prisma, config);
    const predictionService = new PredictionService(prisma, matchService);
    app = createApp({ prisma, config, logger: silentLogger, auth, authMiddleware, matchService, predictionService });
    simulator = new Simulator({
      prisma,
      config,
      backend: new MemoryRealtimeBackend(),
      logger: silentLogger,
    });
  });

  beforeEach(async () => {
    await simulator.stop();
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
    await simulator.start({ scheduleTicks: false });
  });

  afterAll(async () => {
    await simulator.stop();
    await prisma.$disconnect();
  });

  it('requires auth for current and submit, validates payloads, and allows public leaderboard reads', async () => {
    await request(app).get('/api/matches/demo/predictions/current').expect(401);
    await request(app)
      .post('/api/matches/demo/predictions')
      .send({ loopNo: 1, innings: 1, overNo: 1, bucket: 'LOW' })
      .expect(401);

    const fan = await signupFan('fan@example.com', 'fan_one');
    await request(app)
      .get('/api/matches/nope/predictions/current')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(404);

    const badBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: 'HUGE' });
    expect(badBucket.status).toBe(400);
    expect(badBucket.body.error.code).toBe('VALIDATION_ERROR');

    const badOver = await submitPick(fan, 7, 'LOW');
    expect(badOver.status).toBe(400);
    expect(badOver.body.error.code).toBe('VALIDATION_ERROR');

    const badInnings = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 3, over: 1, bucket: '0-5' })
      .expect(400);
    expect(badInnings.body.error.code).toBe('VALIDATION_ERROR');

    const leaderboard = await request(app).get('/api/matches/demo/predictions/leaderboard').expect(200);
    expect(leaderboard.body).toEqual({ top: [], me: null });
    await request(app).get('/api/matches/demo/predictions/leaderboard?limit=0').expect(400);
  });

  it('returns the open next-over window and lets a fan create, repeat and change one pick', async () => {
    const fan = await signupFan('fan@example.com', 'fan_one');
    const initial = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(initial.body.window).toMatchObject({
      loopNo: 1,
      innings: 1,
      overNo: 1,
      ballsUntilLock: 0,
      phase: 'LOOP_START',
    });
    expect(initial.body.window.options.map((option: { bucket: string }) => option.bucket)).toEqual([
      '0-5',
      '6-10',
      '11+',
    ]);
    expect(initial.body.myPrediction).toBeNull();
    expect(initial.body.lastResult).toBeNull();
    expect(initial.body.leaderboard).toEqual({ top: [], me: null });

    const first = await submitPick(fan, 1, 'LOW');
    expect(first.status).toBe(201);
    expect(first.body.prediction).toMatchObject({
      userId: fan.user.id,
      loopNo: 1,
      innings: 1,
      overNo: 1,
      bucket: '0-5',
      status: 'OPEN',
      points: null,
      lockedAt: null,
    });

    const same = await submitPick(fan, 1, 'LOW');
    expect(same.status).toBe(200);
    expect(same.body.prediction.id).toBe(first.body.prediction.id);

    const changed = await submitPick(fan, 1, 'HIGH');
    expect(changed.status).toBe(200);
    expect(changed.body.prediction).toMatchObject({ id: first.body.prediction.id, bucket: '11+', status: 'OPEN' });

    const stored = await prisma.prediction.findMany({ where: { matchId: 'demo', userId: fan.user.id } });
    expect(stored).toHaveLength(1);

    const current = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(current.body.myPrediction).toMatchObject({ id: first.body.prediction.id, bucket: '11+', status: 'OPEN' });

    const wrongWindow = await submitPick(fan, 2, 'LOW');
    expect(wrongWindow.status).toBe(409);
    expect(wrongWindow.body.error.code).toBe('WINDOW_MISMATCH');

    // A client-supplied loopNo is ignored: the server fills the current loop.
    const withLegacyLoopNo = await submitPick(fan, 1, 'LOW', 1, { loopNo: 99 });
    expect(withLegacyLoopNo.status).toBe(200);
    expect(withLegacyLoopNo.body.prediction).toMatchObject({ loopNo: 1, bucket: '0-5' });
  });

  it('locks a pick on the first delivery of its over and rejects late submissions', async () => {
    const fan = await signupFan('fan@example.com', 'fan_one');
    const created = await submitPick(fan, 1, 'MID').expect(201);
    const tick = await simulator.tickOnce();
    expect(tick.seq).toBe(1);
    expect(tick.lockedCount).toBe(1);

    const locked = await prisma.prediction.findUniqueOrThrow({ where: { id: created.body.prediction.id } });
    expect(locked.status).toBe('LOCKED');
    expect(locked.lockedAt).not.toBeNull();

    const late = await submitPick(fan, 1, 'LOW');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('PREDICTION_LOCKED');

    const nextOver = await submitPick(fan, 2, 'LOW');
    expect(nextOver.status).toBe(201);
    expect(nextOver.body.prediction).toMatchObject({ overNo: 2, status: 'OPEN' });

    const current = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(current.body.window).toMatchObject({ loopNo: 1, innings: 1, overNo: 2 });
    expect(current.body.myPrediction).toMatchObject({ overNo: 2, bucket: '0-5', status: 'OPEN' });
  });

  it('scores exact=10, adjacent=3, miss=0 once the over ends and never double-scores on later ticks', async () => {
    const fans = await Promise.all([
      signupFan('a@example.com', 'fan_a'),
      signupFan('b@example.com', 'fan_b'),
      signupFan('c@example.com', 'fan_c'),
      signupFan('d@example.com', 'fan_d'),
    ]);
    const [fanA, fanB, fanC, fanD] = fans;
    await submitPick(fanA, 1, 'LOW').expect(201);
    await submitPick(fanB, 1, 'MID').expect(201);
    await submitPick(fanC, 1, 'HIGH').expect(201);

    let completedOverRuns: number | null = null;
    for (let i = 0; i < 30 && completedOverRuns === null; i += 1) {
      const tick = await simulator.tickOnce();
      if (tick.overEnded && tick.overNo === 1 && tick.innings === 1) {
        completedOverRuns = tick.actualOverRuns;
      }
    }
    expect(completedOverRuns).not.toBeNull();
    const actualRuns = completedOverRuns as number;
    const actualBucket = bucketForRuns(actualRuns);

    const rows = await prisma.prediction.findMany({ where: { matchId: 'demo', loopNo: 1, innings: 1, overNo: 1 } });
    expect(rows).toHaveLength(3);
    const expectedPoints: Record<string, number> = {
      [fanA.user.id]: scorePrediction('LOW', actualRuns).points,
      [fanB.user.id]: scorePrediction('MID', actualRuns).points,
      [fanC.user.id]: scorePrediction('HIGH', actualRuns).points,
    };
    for (const row of rows) {
      expect(row.status).toBe('SCORED');
      expect(row.points).toBe(expectedPoints[row.userId]);
      expect(row.scoredAt).not.toBeNull();
    }
    const scoredAtBefore = new Map(rows.map((row) => [row.id, row.scoredAt?.getTime()]));

    // Two more balls after the over must not re-settle anything.
    await simulator.tickOnce();
    await simulator.tickOnce();
    const rowsAfter = await prisma.prediction.findMany({ where: { matchId: 'demo', loopNo: 1, innings: 1, overNo: 1 } });
    for (const row of rowsAfter) {
      expect(row.status).toBe('SCORED');
      expect(row.points).toBe(expectedPoints[row.userId]);
      expect(row.scoredAt?.getTime()).toBe(scoredAtBefore.get(row.id));
    }

    // lastResult is derived from the stored balls and matches the scored row.
    const currentA = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${fanA.token}`)
      .expect(200);
    expect(currentA.body.lastResult).toMatchObject({
      loopNo: 1,
      innings: 1,
      overNo: 1,
      bucket: '0-5',
      actualRuns,
      actualBucket: toApiPredictionBucket(actualBucket),
      points: expectedPoints[fanA.user.id],
      outcome: scorePrediction('LOW', actualRuns).outcome,
    });

    const leaderboard = await request(app)
      .get('/api/matches/demo/predictions/leaderboard?limit=2')
      .set('Authorization', `Bearer ${fanA.token}`)
      .expect(200);
    expect(leaderboard.body.top).toHaveLength(2);
    expect(leaderboard.body.top[0].points).toBeGreaterThanOrEqual(leaderboard.body.top[1].points);
    expect(leaderboard.body.me).toMatchObject({ userId: fanA.user.id, username: 'fan_a', scored: 1 });
    expect(leaderboard.body.me.points).toBe(expectedPoints[fanA.user.id]);

    // A fan with no scored predictions is not ranked yet.
    const currentD = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${fanD.token}`)
      .expect(200);
    expect(currentD.body.leaderboard.me).toBeNull();
    expect(currentD.body.lastResult).toBeNull();

    // Leaderboard ranks every scored fan and totals points correctly.
    const full = await request(app).get('/api/matches/demo/predictions/leaderboard').expect(200);
    expect(full.body.top).toHaveLength(3);
    expect(full.body.top.reduce((sum: number, row: { points: number }) => sum + row.points, 0)).toBe(
      rows.reduce((sum, row) => sum + (row.points ?? 0), 0),
    );
    expect(full.body.top.map((row: { rank: number }) => row.rank)).toEqual([1, 2, 3]);
  });

  it('keeps the first-ball cutoff exact under concurrent submissions and a simulator tick', async () => {
    const fans = await Promise.all(
      Array.from({ length: 5 }, (_, index) => signupFan(`race${index}@example.com`, `race_fan_${index}`)),
    );
    const buckets: PredictionBucket[] = ['LOW', 'MID', 'HIGH', 'LOW', 'MID'];
    const results = await Promise.allSettled([
      ...fans.map((fan, index) => submitPick(fan, 1, buckets[index])),
      simulator.tickOnce(),
    ]);
    const tickResult = results[results.length - 1];
    expect(tickResult.status).toBe('fulfilled');

    const responses = results.slice(0, -1) as Array<PromiseFulfilledResult<request.Response>>;
    for (const response of responses) {
      expect([201, 409]).toContain(response.value.status);
      if (response.value.status === 409) expect(response.value.body.error.code).toBe('PREDICTION_LOCKED');
    }

    const rows = await prisma.prediction.findMany({ where: { matchId: 'demo', loopNo: 1, innings: 1, overNo: 1 } });
    const created = responses.filter((response) => response.value.status === 201);
    expect(rows).toHaveLength(created.length);
    // Nobody may be left OPEN once the first ball is committed.
    expect(rows.every((row) => row.status === 'LOCKED')).toBe(true);
  });

  it('serialises concurrent picks from the same fan without creating duplicates', async () => {
    const fan = await signupFan('same@example.com', 'same_fan');
    const responses = await Promise.all([
      submitPick(fan, 1, 'LOW'),
      submitPick(fan, 1, 'MID'),
      submitPick(fan, 1, 'HIGH'),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 200, 201]);
    const rows = await prisma.prediction.findMany({ where: { matchId: 'demo', userId: fan.user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('OPEN');
    expect(['LOW', 'MID', 'HIGH']).toContain(rows[0].bucket);
  });
});
