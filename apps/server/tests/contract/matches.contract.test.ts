import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/app';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createAuthMiddleware } from '../../src/middleware/auth';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ensureDemoMatch, MatchService } from '../../src/modules/matches/match.service';
import { Simulator } from '../../src/modules/simulator/simulator';
import { MemoryRealtimeBackend } from '../../src/realtime';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

describe('Phase 2 contract — matches, scorecard & balls', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let matchService: MatchService;
  let simulator: Simulator;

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
    matchService = new MatchService(prisma, config);
    app = createApp({ prisma, config, logger: silentLogger, auth, authMiddleware, matchService });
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

  it('returns an empty pre-game snapshot and window for the demo match', async () => {
    const res = await request(app).get('/api/matches/demo').expect(200);
    expect(res.body.snapshot.matchId).toBe('demo');
    expect(res.body.snapshot.loopNo).toBe(1);
    expect(res.body.snapshot.lastSeq).toBe(0);
    expect(res.body.snapshot.score).toMatchObject({
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      overs: '0.0',
      inningsNo: 1,
      target: null,
      completed: false,
    });
    expect(res.body.snapshot.score.battingTeam.code).toBe('HH');
    expect(res.body.snapshot.activeWindow).toMatchObject({
      loopNo: 1,
      innings: 1,
      overNo: 1,
      ballsUntilLock: 0,
    });
    expect(res.body.recentBalls).toEqual([]);
  });

  it('reflects simulated balls in the snapshot, scorecard and newest-first feed', async () => {
    const ticks = [await simulator.tickOnce(), await simulator.tickOnce(), await simulator.tickOnce()];
    const expectedRuns = ticks.reduce((sum, t) => sum + t.ballEvent.data.ball.totalRuns, 0);
    const expectedLegal = ticks.filter((t) => t.ballEvent.data.ball.isLegal).length;

    const res = await request(app).get('/api/matches/demo').expect(200);
    expect(res.body.snapshot.lastSeq).toBe(3);
    expect(res.body.snapshot.score.runs).toBe(expectedRuns);
    expect(res.body.snapshot.score.legalBalls).toBe(expectedLegal);
    expect(res.body.snapshot.scorecard.innings[0].runs).toBe(expectedRuns);
    expect(res.body.recentBalls.map((b: { ball: { seq: number } }) => b.ball.seq)).toEqual([3, 2, 1]);
    expect(res.body.recentBalls[0].ball.overNo).toBe(1);
    expect(res.body.recentBalls[0].ball.balls).toBeUndefined();
    expect(res.body.recentBalls[0].ball.summary).toEqual(expect.any(String));
  });

  it('serves a scorecard, supports loop selection, and paginates balls', async () => {
    for (let i = 0; i < 4; i += 1) await simulator.tickOnce();
    const scorecard = await request(app).get('/api/matches/demo/scorecard').expect(200);
    expect(scorecard.body.snapshot.scorecard.innings).toHaveLength(2);
    expect(scorecard.body.snapshot.scorecard.innings[0].batters).toHaveLength(11);
    expect(scorecard.body.snapshot.scorecard.innings[0].bowlers.length).toBeGreaterThan(0);

    const historical = await request(app).get('/api/matches/demo/scorecard?loopNo=99').expect(200);
    expect(historical.body.snapshot.loopNo).toBe(99);
    expect(historical.body.snapshot.score.runs).toBe(0);
    expect(historical.body.snapshot.activeWindow).toBeNull();

    const page1 = await request(app).get('/api/matches/demo/balls?limit=2').expect(200);
    expect(page1.body.balls.map((b: { ball: { seq: number } }) => b.ball.seq)).toEqual([4, 3]);
    const page2 = await request(app).get('/api/matches/demo/balls?limit=2&beforeSeq=3').expect(200);
    expect(page2.body.balls.map((b: { ball: { seq: number } }) => b.ball.seq)).toEqual([2, 1]);

    await request(app).get('/api/matches/demo/balls?limit=0').expect(400);
    await request(app).get('/api/matches/nope').expect(404);
    await request(app).get('/api/matches/nope/scorecard').expect(404);
  });
});
