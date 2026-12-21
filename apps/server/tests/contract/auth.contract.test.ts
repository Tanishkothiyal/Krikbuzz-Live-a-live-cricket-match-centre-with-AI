import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/app';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createAuthMiddleware } from '../../src/middleware/auth';
import { AuthService } from '../../src/modules/auth/auth.service';
import { MatchService } from '../../src/modules/matches/match.service';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

describe('Phase 1 contract — auth & roles', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let auth: AuthService;

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    const config = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      ADMIN_EMAIL: 'admin@krikbuzz.test',
      ADMIN_USERNAME: 'test_admin',
      ADMIN_PASSWORD: 'AdminPass123!',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: 'test-api',
    });
    auth = new AuthService(prisma, config, silentLogger);
    const authMiddleware = createAuthMiddleware(auth);
    const matchService = new MatchService(prisma, config);
    app = createApp({ prisma, config, logger: silentLogger, auth, authMiddleware, matchService });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await auth.seedAdmin();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('exposes a health endpoint', async () => {
    const res = await request(app).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('signs up a fan and ignores a client-supplied ADMIN role', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'Fan@Example.com', username: 'fan_one', password: 'password123', role: 'ADMIN' })
      .expect(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email: 'fan@example.com', username: 'fan_one', role: 'FAN' });
    expect(res.body.user.passwordHash).toBeUndefined();
    const stored = await prisma.user.findUniqueOrThrow({ where: { email: 'fan@example.com' } });
    expect(stored.role).toBe('FAN');
    expect(stored.passwordHash).not.toBe('password123');
    expect(stored.passwordHash.startsWith('$2')).toBe(true);
  });

  it('rejects duplicate emails/usernames and invalid signup payloads', async () => {
    await request(app)
      .post('/api/auth/signup')
      .send({ email: 'dup@example.com', username: 'dup_user', password: 'password123' })
      .expect(201);
    const dupEmail = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'dup@example.com', username: 'other_user', password: 'password123' })
      .expect(409);
    expect(dupEmail.body.error.code).toBe('EMAIL_TAKEN');
    await request(app)
      .post('/api/auth/signup')
      .send({ email: 'other@example.com', username: 'dup_user', password: 'password123' })
      .expect(409);
    const bad = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'not-an-email', username: 'x', password: 'short' })
      .expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in, returns the current user and rejects bad credentials', async () => {
    await request(app)
      .post('/api/auth/signup')
      .send({ email: 'login@example.com', username: 'login_user', password: 'password123' })
      .expect(201);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'LOGIN@example.com', password: 'password123' })
      .expect(200);
    expect(login.body.user.username).toBe('login_user');
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`)
      .expect(200);
    expect(me.body.user.email).toBe('login@example.com');
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'login@example.com', password: 'wrong-password' })
      .expect(401);
    await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'password123' }).expect(401);
  });

  it('requires a valid bearer token for /me', async () => {
    await request(app).get('/api/auth/me').expect(401);
    const bad = await request(app).get('/api/auth/me').set('Authorization', 'Bearer not.a.jwt').expect(401);
    expect(bad.body.error.code).toBe('INVALID_TOKEN');
  });

  it('seeds the admin from env and enforces the ADMIN role', async () => {
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.test', password: 'AdminPass123!' })
      .expect(200);
    expect(adminLogin.body.user.role).toBe('ADMIN');
    const status = await request(app)
      .get('/api/admin/status')
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
      .expect(200);
    expect(status.body.counts.admins).toBe(1);

    const fan = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'fan@example.com', username: 'fan_user', password: 'password123' })
      .expect(201);
    const forbidden = await request(app)
      .get('/api/admin/status')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    await request(app).get('/api/admin/status').expect(401);
  });
});
