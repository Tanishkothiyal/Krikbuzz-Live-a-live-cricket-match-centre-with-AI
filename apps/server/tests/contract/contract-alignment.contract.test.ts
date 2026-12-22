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

describe('Public contract alignment — health, auth, matches, predictions, chat, ask, simulate', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let auth: AuthService;
  let simulator: Simulator;

  const BASE_ENV = {
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-that-is-long-enough-123456',
    BCRYPT_ROUNDS: '4',
    ADMIN_EMAIL: 'admin@krikbuzz.test',
    ADMIN_USERNAME: 'contract_admin',
    ADMIN_PASSWORD: 'AdminPass123!',
    LOG_LEVEL: 'silent',
    INSTANCE_ID: 'contract-test',
    SIMULATOR_ENABLED: 'false',
    LLM_PROVIDER: 'local',
  };

  async function signup(name: string, email = `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`) {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'password123', name });
    return res;
  }

  async function adminToken(): Promise<string> {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: BASE_ENV.ADMIN_EMAIL, password: BASE_ENV.ADMIN_PASSWORD })
      .expect(200);
    return res.body.token as string;
  }

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    const config = parseConfig({ ...BASE_ENV, DATABASE_URL: getTestDatabaseUrl() });
    auth = new AuthService(prisma, config, silentLogger);
    const authMiddleware = createAuthMiddleware(auth);
    const matchService = new MatchService(prisma, config);
    const backend = new MemoryRealtimeBackend();
    simulator = new Simulator({ prisma, config, backend, logger: silentLogger });
    app = createApp({
      prisma,
      config,
      logger: silentLogger,
      auth,
      authMiddleware,
      matchService,
      backend,
      simulator,
    });
  });

  beforeEach(async () => {
    await simulator.stop();
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
    await auth.seedAdmin();
    await simulator.start({ scheduleTicks: false });
  });

  afterAll(async () => {
    await simulator.stop();
    await prisma.$disconnect();
  });

  it('exposes GET /api/health -> {status:"ok"}, name-based signup that ignores role, login and GET /api/matches', async () => {
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body).toEqual({ status: 'ok' });

    const fan = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'Contract@Example.com', password: 'password123', name: 'Contract Fan', role: 'ADMIN' })
      .expect(201);
    expect(fan.body.token).toEqual(expect.any(String));
    expect(fan.body.user).toMatchObject({
      email: 'contract@example.com',
      name: 'Contract Fan',
      username: 'Contract Fan',
      role: 'FAN',
    });
    const stored = await prisma.user.findUniqueOrThrow({ where: { email: 'contract@example.com' } });
    expect(stored.role).toBe('FAN');

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'contract@example.com', password: 'password123' })
      .expect(200);
    expect(login.body.token).toEqual(expect.any(String));
    expect(login.body.user).toMatchObject({ email: 'contract@example.com', role: 'FAN' });

    const matches = await request(app).get('/api/matches').expect(200);
    expect(Array.isArray(matches.body.matches)).toBe(true);
    expect(matches.body.matches).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'demo', name: expect.any(String) })]),
    );
  });

  it('makes POST /api/matches/:id/simulate admin-only and safe for concurrent calls', async () => {
    const fan = await signup('Sim Fan').then((res) => res.body);
    await request(app).post('/api/matches/demo/simulate').expect(401);
    await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(403);

    const token = await adminToken();
    const responses = await Promise.all(
      Array.from({ length: 3 }, () =>
        request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${token}`),
      ),
    );
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, seq: expect.any(Number), loopNo: 1, innings: 1, overNo: 1 });
    }
    const rows = await prisma.ball.findMany({ where: { matchId: 'demo' }, orderBy: { seq: 'asc' } });
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(new Set(rows.map((row) => row.seq)).size).toBe(rows.length);
    for (const res of responses) {
      expect(rows.map((row) => row.seq)).toContain(res.body.seq);
    }

    // A normal leader tick continues from the same never-resetting sequence.
    const next = await simulator.tickOnce();
    expect(next.seq).toBe(rows[rows.length - 1].seq + 1);
  });

  it('serves GET /api/matches/:id/balls?since=<seq> as {balls:[...]} in ascending order with root fields', async () => {
    for (let i = 0; i < 4; i += 1) await simulator.tickOnce();

    const since = await request(app).get('/api/matches/demo/balls?since=1').expect(200);
    expect(Array.isArray(since.body.balls)).toBe(true);
    expect(since.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3, 4]);
    for (const ball of since.body.balls) {
      expect(ball.ball.seq).toBe(ball.seq);
      expect(ball.innings).toBe(1);
      expect(ball.overNo).toBe(1);
    }

    const all = await request(app).get('/api/matches/demo/balls?since=0').expect(200);
    expect(all.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3, 4]);
    const none = await request(app).get('/api/matches/demo/balls?since=4').expect(200);
    expect(none.body.balls).toEqual([]);
  });

  it('accepts {innings, over, bucket} with range labels, fills loopNo server-side and exposes /leaderboard', async () => {
    const fan = await signup('Predict Fan').then((res) => res.body);
    const token = fan.token as string;

    const current = await request(app)
      .get('/api/matches/demo/predictions/current')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(current.body.window.options.map((option: { bucket: string }) => option.bucket)).toEqual([
      '0-5',
      '6-10',
      '11+',
    ]);

    const created = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(201);
    expect(created.body.prediction).toMatchObject({ loopNo: 1, innings: 1, overNo: 1, bucket: '0-5' });
    const stored = await prisma.prediction.findUniqueOrThrow({ where: { id: created.body.prediction.id } });
    expect(stored.bucket).toBe('LOW');

    // No loopNo is needed; even if an old client sends one it is ignored.
    const changed = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: '11+', loopNo: 999 })
      .expect(200);
    expect(changed.body.prediction).toMatchObject({
      id: created.body.prediction.id,
      loopNo: 1,
      bucket: '11+',
    });

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: 'LOW' })
      .expect(400);

    const leaderboard = await request(app).get('/api/matches/demo/leaderboard').expect(200);
    expect(leaderboard.body).toEqual({ top: [], me: null });
    const alias = await request(app)
      .get('/api/matches/demo/leaderboard')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(alias.body).toEqual({ top: [], me: null });
    const aliasOld = await request(app).get('/api/matches/demo/predictions/leaderboard').expect(200);
    expect(aliasOld.body).toEqual({ top: [], me: null });
  });

  it('accepts chat {text}, blocks abuse with 422 and rate-limits at 5 messages per 10 seconds', async () => {
    const fan = await signup('Chat Fan').then((res) => res.body);
    const sent = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: 'What a shot!' })
      .expect(201);
    expect(sent.body.message).toMatchObject({ body: 'What a shot!', text: 'What a shot!' });
    const stored = await prisma.chatMessage.findMany({ where: { matchId: 'demo', userId: fan.user.id } });
    expect(stored.map((row) => row.body)).toEqual(['What a shot!']);

    const abusiveFan = await signup('Abuse Fan').then((res) => res.body);
    const blocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${abusiveFan.token}`)
      .send({ text: 'you are an idiot' })
      .expect(422);
    expect(blocked.body.error.code).toBe('MESSAGE_BLOCKED');

    const fastFan = await signup('Fast Fan').then((res) => res.body);
    for (let index = 1; index <= 5; index += 1) {
      await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fastFan.token}`)
        .send({ text: `Message ${index}` })
        .expect(201);
    }
    const limited = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fastFan.token}`)
      .send({ text: 'Message 6' })
      .expect(429);
    expect(limited.body.error.code).toBe('CHAT_RATE_LIMITED');
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('returns a top-level answer string from POST /api/matches/:id/ask', async () => {
    const fan = await signup('Ask Fan').then((res) => res.body);
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ question: "What's the score?" })
      .expect(200);
    expect(res.body.answer).toEqual(expect.any(String));
    expect(res.body.answer.length).toBeGreaterThan(0);
    expect(res.body).toMatchObject({ kind: 'answer', grounded: true });
  });
});
