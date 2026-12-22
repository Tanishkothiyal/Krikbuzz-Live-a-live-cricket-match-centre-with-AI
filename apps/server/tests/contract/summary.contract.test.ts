import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { InningsSummaryDTO } from '@krikbuzz/shared';
import { createApp } from '../../src/app';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { createAuthMiddleware } from '../../src/middleware/auth';
import { isGroundedInData } from '../../src/modules/ai/grounding';
import type { LlmClientLike, LlmCompletionRequest } from '../../src/modules/ai/llm.client';
import { SummaryService } from '../../src/modules/ai/summary.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ensureDemoMatch, MatchService } from '../../src/modules/matches/match.service';
import { MemoryRealtimeBackend } from '../../src/realtime';
import { buildInnings } from '../helpers/balls';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

class SummaryFakeLlm implements LlmClientLike {
  readonly provider = 'gemini' as const;
  calls: LlmCompletionRequest[] = [];

  constructor(private readonly response: string) {}

  complete(request: LlmCompletionRequest): Promise<string> {
    this.calls.push(request);
    return Promise.resolve(this.response);
  }
}

describe('Phase 7 contract — innings summary with computed stats and grounded highlights', () => {
  let prisma: PrismaClient;
  let config: ReturnType<typeof parseConfig>;
  let auth: AuthService;
  let authMiddleware: ReturnType<typeof createAuthMiddleware>;
  let matchService: MatchService;
  let app: ReturnType<typeof createApp>;

  function appWithSummary(summaryService: SummaryService): ReturnType<typeof createApp> {
    return createApp({
      prisma,
      config,
      logger: silentLogger,
      auth,
      authMiddleware,
      matchService,
      backend: new MemoryRealtimeBackend(),
      summaryService,
    });
  }

  function localSummaryService(): SummaryService {
    return new SummaryService({
      prisma,
      config,
      logger: silentLogger,
      matchService,
      llm: null,
    });
  }

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    config = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: 'test-summary',
      SIMULATOR_ENABLED: 'false',
      LLM_PROVIDER: 'local',
    });
    auth = new AuthService(prisma, config, silentLogger);
    authMiddleware = createAuthMiddleware(auth);
    matchService = new MatchService(prisma, config);

    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);

    // First innings: six overs, pattern [4, 1, 6, 0, 2, 0] repeated -> 78/0 in 6.0 overs.
    const pattern = [4, 1, 6, 0, 2, 0];
    const specs = Array.from({ length: 36 }, (_, index) => ({ runs: pattern[index % 6] }));
    const balls = buildInnings(1, specs, 1);
    await prisma.ball.createMany({
      data: balls.map((ball) => ({
        matchId: 'demo',
        seq: ball.seq,
        loopNo: ball.loopNo,
        innings: ball.innings,
        overNo: ball.overNo,
        deliveryNo: ball.deliveryNo,
        legalBall: ball.legalBall,
        strikerId: ball.strikerId,
        nonStrikerId: ball.nonStrikerId,
        bowlerId: ball.bowlerId,
        runsBat: ball.runsBat,
        extraRuns: ball.extraRuns,
        extraType: ball.extraType,
        isWicket: ball.isWicket,
        wicketType: ball.wicketType,
        dismissedPlayerId: ball.dismissedPlayerId,
      })),
    });
    await prisma.matchState.update({ where: { matchId: 'demo' }, data: { lastSeq: 36 } });

    app = appWithSummary(localSummaryService());
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('builds a completed first-innings summary with 3 computed highlights and caches it', async () => {
    const res = await request(app).get('/api/matches/demo/summary?loopNo=1&innings=1').expect(200);
    const body = res.body as InningsSummaryDTO & { stats: Record<string, unknown> };

    expect(body).toMatchObject({
      loopNo: 1,
      innings: 1,
      completed: true,
      source: 'TEMPLATE',
    });
    expect(body.stats).toMatchObject({
      runs: 78,
      wickets: 0,
      overs: '6.0',
      legalBalls: 36,
      runRate: 13,
      completed: true,
      status: 'COMPLETED',
      fours: 6,
      sixes: 6,
    });
    expect(body.summary).toContain('Harbour Hurricanes');
    expect(body.summary).toContain('78/0');
    expect(body.summary).toContain('6.0');
    expect(body.highlights).toHaveLength(3);
    expect(body.highlights[0]).toContain('78/0');
    expect(isGroundedInData(body.summary, body.stats)).toBe(true);
    for (const highlight of body.highlights) {
      expect(isGroundedInData(highlight, body.stats)).toBe(true);
    }

    const stored = await prisma.inningsSummary.findUnique({
      where: { matchId_loopNo_innings: { matchId: 'demo', loopNo: 1, innings: 1 } },
    });
    expect(stored).not.toBeNull();
    expect(stored?.source).toBe('TEMPLATE');
    expect(stored?.summary).toBe(body.summary);
    expect(Array.isArray(stored?.highlights)).toBe(true);
    expect(stored?.highlights).toHaveLength(3);

    // Second call returns the cached row instead of regenerating/persisting again.
    const cached = await request(app).get('/api/matches/demo/summary?loopNo=1&innings=1').expect(200);
    expect(cached.body).toEqual(body);
    expect(
      await prisma.inningsSummary.count({
        where: { matchId: 'demo', loopNo: 1, innings: 1 },
      }),
    ).toBe(1);

    // Omitting loopNo resolves the current loop.
    const currentLoop = await request(app).get('/api/matches/demo/summary?innings=1').expect(200);
    expect(currentLoop.body.loopNo).toBe(1);
    expect(currentLoop.body.summary).toBe(body.summary);
  });

  it('returns an in-progress/not-started summary without caching it', async () => {
    const res = await request(app).get('/api/matches/demo/summary?loopNo=1&innings=2').expect(200);
    const body = res.body as InningsSummaryDTO;

    expect(body).toMatchObject({
      loopNo: 1,
      innings: 2,
      completed: false,
      source: 'TEMPLATE',
    });
    expect(body.highlights).toHaveLength(3);
    expect(body.summary).toContain('Strikers');
    expect(body.summary).toContain('0/0');
    expect(body.stats).toMatchObject({ runs: 0, wickets: 0, overs: '0.0', target: 79, runsNeeded: 79 });
    expect(isGroundedInData(body.summary, body.stats)).toBe(true);
    for (const highlight of body.highlights) {
      expect(isGroundedInData(highlight, body.stats)).toBe(true);
    }
    expect(
      await prisma.inningsSummary.count({
        where: { matchId: 'demo', loopNo: 1, innings: 2 },
      }),
    ).toBe(0);
  });

  it('validates query params and reports unknown matches/loops with 404', async () => {
    await request(app).get('/api/matches/demo/summary').expect(400);
    await request(app).get('/api/matches/demo/summary?innings=3').expect(400);
    await request(app).get('/api/matches/demo/summary?loopNo=0&innings=1').expect(400);

    const noMatch = await request(app).get('/api/matches/nope/summary?innings=1').expect(404);
    expect(noMatch.body.error.code).toBe('MATCH_NOT_FOUND');

    const noLoop = await request(app)
      .get('/api/matches/demo/summary?loopNo=999&innings=1')
      .expect(404);
    expect(noLoop.body.error.code).toBe('SUMMARY_NOT_FOUND');
  });

  it('uses a grounded AI summary when available and reuses the AI cached row for later requests', async () => {
    await prisma.inningsSummary.deleteMany({ where: { matchId: 'demo', loopNo: 1, innings: 1 } });
    const aiText = JSON.stringify({
      summary: 'Harbour Hurricanes posted 78/0 in 6.0 overs at 13.00 an over.',
      highlights: [
        'They scored 78 runs from 36 balls.',
        'Their run rate was 13.00 an over.',
        'The top partnership added 78 runs.',
      ],
    });
    const llm = new SummaryFakeLlm(aiText);
    const aiService = new SummaryService({
      prisma,
      config,
      logger: silentLogger,
      matchService,
      llm,
    });
    const aiApp = appWithSummary(aiService);

    const res = await request(aiApp).get('/api/matches/demo/summary?loopNo=1&innings=1').expect(200);
    const body = res.body as InningsSummaryDTO;
    expect(body).toMatchObject({
      completed: true,
      source: 'AI',
      summary: 'Harbour Hurricanes posted 78/0 in 6.0 overs at 13.00 an over.',
      highlights: [
        'They scored 78 runs from 36 balls.',
        'Their run rate was 13.00 an over.',
        'The top partnership added 78 runs.',
      ],
    });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0].json).toBe(true);
    expect(llm.calls[0].system).toContain('stats JSON');
    const promptPayload = JSON.parse(llm.calls[0].user) as { stats: { runs: number } };
    expect(promptPayload.stats.runs).toBe(78);

    const stored = await prisma.inningsSummary.findUniqueOrThrow({
      where: { matchId_loopNo_innings: { matchId: 'demo', loopNo: 1, innings: 1 } },
    });
    expect(stored.source).toBe('AI');

    // Local app (no LLM) still returns the already-cached AI summary.
    const cached = await request(app).get('/api/matches/demo/summary?loopNo=1&innings=1').expect(200);
    expect(cached.body.source).toBe('AI');
    expect(cached.body.summary).toBe(body.summary);
  });

  it('rejects hallucinated AI numbers and falls back to the computed template summary', async () => {
    await prisma.inningsSummary.deleteMany({ where: { matchId: 'demo', loopNo: 1, innings: 1 } });
    const llm = new SummaryFakeLlm(
      JSON.stringify({
        summary: 'Harbour Hurricanes posted 999/0 in 99 overs.',
        highlights: ['They scored 999 runs.', 'The run rate was 99.00.', 'The partnership added 999 runs.'],
      }),
    );
    const service = new SummaryService({
      prisma,
      config,
      logger: silentLogger,
      matchService,
      llm,
    });
    const aiApp = appWithSummary(service);

    const res = await request(aiApp).get('/api/matches/demo/summary?loopNo=1&innings=1').expect(200);
    const body = res.body as InningsSummaryDTO;
    expect(body.source).toBe('TEMPLATE');
    expect(body.summary).not.toContain('999');
    expect(body.summary).toContain('78/0');
    expect(body.highlights).toHaveLength(3);
    expect(body.highlights.join(' ')).not.toContain('999');
    expect(llm.calls).toHaveLength(1);

    const stored = await prisma.inningsSummary.findUniqueOrThrow({
      where: { matchId_loopNo_innings: { matchId: 'demo', loopNo: 1, innings: 1 } },
    });
    expect(stored.source).toBe('TEMPLATE');
  });
});
