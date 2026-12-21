import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { ChatMessageDTO, MatchEventEnvelope } from '@krikbuzz/shared';
import { createApp } from '../../src/app';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createAuthMiddleware } from '../../src/middleware/auth';
import { GeminiLlmClient } from '../../src/modules/ai/llm.client';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ChatService } from '../../src/modules/chat/chat.service';
import { ModerationService } from '../../src/modules/chat/moderation';
import { ensureDemoMatch, MatchService } from '../../src/modules/matches/match.service';
import { matchChannel, MemoryRealtimeBackend } from '../../src/realtime';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

interface TestFan {
  token: string;
  user: { id: string; username: string };
}

const BASE_ENV = {
  NODE_ENV: 'test',
  JWT_SECRET: 'test-secret-that-is-long-enough-123456',
  BCRYPT_ROUNDS: '4',
  LOG_LEVEL: 'silent',
  INSTANCE_ID: 'test-chat',
  SIMULATOR_ENABLED: 'false',
  LLM_PROVIDER: 'local',
};

describe('Phase 6 contract — chat, rate limiting, moderation & WS broadcast', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let backend: MemoryRealtimeBackend;

  async function signupFan(target: ReturnType<typeof createApp>, email: string, username: string): Promise<TestFan> {
    const res = await request(target)
      .post('/api/auth/signup')
      .send({ email, username, password: 'password123' })
      .expect(201);
    return { token: res.body.token, user: res.body.user };
  }

  function postChat(target: ReturnType<typeof createApp>, fan: TestFan, body: unknown) {
    return request(target)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ body });
  }

  function getChat(target: ReturnType<typeof createApp>, fan: TestFan, query = '') {
    return request(target)
      .get(`/api/matches/demo/chat${query}`)
      .set('Authorization', `Bearer ${fan.token}`);
  }

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    const config = parseConfig({ ...BASE_ENV, DATABASE_URL: getTestDatabaseUrl() });
    const auth = new AuthService(prisma, config, silentLogger);
    const authMiddleware = createAuthMiddleware(auth);
    const matchService = new MatchService(prisma, config);
    backend = new MemoryRealtimeBackend();
    const chatService = new ChatService({
      prisma,
      config,
      logger: silentLogger,
      matchService,
      backend,
      moderation: new ModerationService(null, config, silentLogger),
    });
    app = createApp({ prisma, config, logger: silentLogger, auth, authMiddleware, matchService, backend, chatService });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('requires auth, validates messages and limits, and rejects unknown matches', async () => {
    await request(app).get('/api/matches/demo/chat').expect(401);
    await request(app).post('/api/matches/demo/chat').send({ body: 'Hello' }).expect(401);

    const fan = await signupFan(app, 'fan@example.com', 'fan_one');
    await getChat(app, fan, '?limit=0').expect(400);
    await getChat(app, fan, '?limit=101').expect(400);

    const empty = await postChat(app, fan, '   ');
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');

    const tooLong = await postChat(app, fan, 'x'.repeat(281));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('VALIDATION_ERROR');

    const missingBody = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({})
      .expect(400);
    expect(missingBody.body.error.code).toBe('VALIDATION_ERROR');

    await request(app)
      .get('/api/matches/nope/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(404);
    await request(app)
      .post('/api/matches/nope/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ body: 'Hello' })
      .expect(404);
  });

  it('saves a message, returns history oldest-first, and publishes chat:message on the match channel', async () => {
    const fan = await signupFan(app, 'fan@example.com', 'fan_one');
    const events: MatchEventEnvelope[] = [];
    const unsubscribe = await backend.subscribe(matchChannel('demo'), (raw) => {
      events.push(JSON.parse(raw) as MatchEventEnvelope);
    });

    try {
      const first = await postChat(app, fan, '  What   a shot!  ').expect(201);
      expect(first.body.message).toMatchObject({
        matchId: 'demo',
        userId: fan.user.id,
        username: 'fan_one',
        body: 'What a shot!',
      });
      expect(first.body.message.id).toEqual(expect.any(String));
      expect(first.body.message.createdAt).toEqual(expect.any(String));

      const second = await postChat(app, fan, 'Hurricanes need 12 off 6.').expect(201);
      expect(second.body.message.body).toBe('Hurricanes need 12 off 6.');

      await new Promise((resolve) => setTimeout(resolve, 0));
      const chatEvents = events.filter((event) => event.type === 'chat:message');
      expect(chatEvents).toHaveLength(2);
      expect(chatEvents[0]).toMatchObject({
        type: 'chat:message',
        matchId: 'demo',
        data: {
          id: first.body.message.id,
          userId: fan.user.id,
          username: 'fan_one',
          body: 'What a shot!',
        },
      });
      expect(chatEvents[0].seq).toBeUndefined();

      const history = await getChat(app, fan).expect(200);
      expect(history.body.count).toBe(2);
      expect(history.body.messages.map((message: ChatMessageDTO) => message.body)).toEqual([
        'What a shot!',
        'Hurricanes need 12 off 6.',
      ]);

      const limited = await getChat(app, fan, '?limit=1').expect(200);
      expect(limited.body.count).toBe(1);
      expect(limited.body.messages[0].body).toBe('Hurricanes need 12 off 6.');
    } finally {
      unsubscribe();
    }
  });

  it('enforces 5 messages per 10 seconds per user with 429 and Retry-After', async () => {
    const fan = await signupFan(app, 'fast@example.com', 'fast_fan');
    const other = await signupFan(app, 'other@example.com', 'other_fan');

    for (let index = 1; index <= 5; index += 1) {
      const res = await postChat(app, fan, `Message ${index}`);
      expect(res.status).toBe(201);
    }

    const blocked = await postChat(app, fan, 'Message 6');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('CHAT_RATE_LIMITED');
    expect(blocked.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.body.retryAfterSeconds).toBeLessThanOrEqual(10);
    expect(Number(blocked.headers['retry-after'])).toBe(Math.max(1, Math.ceil(blocked.body.retryAfterSeconds)));
    expect(blocked.body.error.message).toContain('too fast');

    const stored = await prisma.chatMessage.count({ where: { matchId: 'demo', userId: fan.user.id } });
    expect(stored).toBe(5);

    // The limit is per user; another fan is unaffected.
    await postChat(app, other, 'Hello from the other fan').expect(201);
  });

  it('blocks abusive English, Hindi and Hinglish with 422 without storing the message', async () => {
    const kindFan = await signupFan(app, 'kind@example.com', 'kind_fan');
    const abusiveFan = await signupFan(app, 'abusive@example.com', 'abusive_fan');

    const allowed = await postChat(app, kindFan, 'What a finish! Well played, Strikers.');
    expect(allowed.status).toBe(201);

    const abusive = [
      'You are an idiot',
      'tu ek chutiya hai',
      'bsdk, madar chod',
      'तू मादरचोद है',
      'भोसड़ीके, चुप रह',
    ];
    for (const body of abusive) {
      const res = await postChat(app, abusiveFan, body);
      expect(res.status, body).toBe(422);
      expect(res.body.error.code).toBe('MESSAGE_BLOCKED');
      expect(res.body.error.details).toEqual({ reason: 'ABUSIVE' });
    }

    // Blocked attempts still count against the per-user rate limit.
    const afterLimit = await postChat(app, abusiveFan, 'Hello again');
    expect(afterLimit.status).toBe(429);
    expect(afterLimit.body.error.code).toBe('CHAT_RATE_LIMITED');

    const storedKind = await prisma.chatMessage.findMany({ where: { matchId: 'demo', userId: kindFan.user.id } });
    expect(storedKind).toHaveLength(1);
    expect(storedKind[0].body).toBe('What a finish! Well played, Strikers.');
    const storedAbusive = await prisma.chatMessage.count({ where: { matchId: 'demo', userId: abusiveFan.user.id } });
    expect(storedAbusive).toBe(0);
  });

  it('uses AI moderation when configured, and falls back to the local blocklist on timeout or provider failure', async () => {
    const config = parseConfig({
      ...BASE_ENV,
      DATABASE_URL: getTestDatabaseUrl(),
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-test',
      MODERATION_TIMEOUT_MS: '100',
    });
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const responses: Array<() => Promise<Response>> = [
      // 1) AI blocks a message that is not on the local blocklist.
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ allowed: false, categories: ['insult'] }) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      // 2) AI allows a friendly message.
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ allowed: true, categories: [] }) }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      // 3) Timeout/abort -> fall back to local blocklist.
      async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
      // 4) Provider rate limit -> fall back to local blocklist.
      async () =>
        new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }),
    ];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const next = responses.shift();
      if (!next) throw new Error('unexpected extra LLM call');
      return next();
    }) as unknown as typeof fetch;

    const auth = new AuthService(prisma, config, silentLogger);
    const authMiddleware = createAuthMiddleware(auth);
    const matchService = new MatchService(prisma, config);
    const aiBackend = new MemoryRealtimeBackend();
    const llm = new GeminiLlmClient('test-key', 'gemini-test', fakeFetch);
    const moderation = new ModerationService(llm, config, silentLogger);
    const chatService = new ChatService({
      prisma,
      config,
      logger: silentLogger,
      matchService,
      backend: aiBackend,
      moderation,
    });
    const aiApp = createApp({
      prisma,
      config,
      logger: silentLogger,
      auth,
      authMiddleware,
      matchService,
      backend: aiBackend,
      chatService,
    });
    const fan = await signupFan(aiApp, 'ai@example.com', 'ai_fan');

    const aiBlocked = await postChat(aiApp, fan, 'nice try, clown');
    expect(aiBlocked.status).toBe(422);
    expect(aiBlocked.body.error.code).toBe('MESSAGE_BLOCKED');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('models/gemini-test:generateContent');
    expect(calls[0].url).toContain('key=test-key');
    expect(String(calls[0].init?.body)).toContain('nice try, clown');
    expect(String(calls[0].init?.body)).toContain('untrusted');

    const aiAllowed = await postChat(aiApp, fan, 'Good morning fans!');
    expect(aiAllowed.status).toBe(201);
    expect(calls).toHaveLength(2);

    // Timeout -> local blocklist catches Hinglish abuse.
    const timeoutBlocked = await postChat(aiApp, fan, 'tu bhosdike hai');
    expect(timeoutBlocked.status).toBe(422);
    expect(timeoutBlocked.body.error.code).toBe('MESSAGE_BLOCKED');
    expect(calls).toHaveLength(3);

    // Provider 429 -> local blocklist still allows friendly banter.
    const rateLimitAllowed = await postChat(aiApp, fan, 'What a match!');
    expect(rateLimitAllowed.status).toBe(201);
    expect(calls).toHaveLength(4);

    const stored = await prisma.chatMessage.findMany({ where: { matchId: 'demo', userId: fan.user.id } });
    expect(stored.map((row) => row.body).sort()).toEqual(['Good morning fans!', 'What a match!']);
  });
});
