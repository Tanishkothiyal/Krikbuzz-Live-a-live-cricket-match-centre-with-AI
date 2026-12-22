import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { BallEventData, CommentaryDTO, MatchEventEnvelope } from '@krikbuzz/shared';
import { parseConfig } from '../../src/env';
import { silentLogger } from '../../src/lib/logger';
import { isGroundedInData } from '../../src/modules/ai/grounding';
import {
  LlmError,
  type LlmClientLike,
  type LlmCompletionRequest,
} from '../../src/modules/ai/llm.client';
import {
  buildBallContext,
  CommentaryService,
} from '../../src/modules/commentary/commentary.service';
import { ensureDemoMatch } from '../../src/modules/matches/match.service';
import { Simulator } from '../../src/modules/simulator/simulator';
import { MemoryRealtimeBackend, matchChannel } from '../../src/realtime';
import { createTestPrisma, getTestDatabaseUrl, resetDatabase } from '../helpers/db';

type CapturedEvent = MatchEventEnvelope<unknown> & { type: string };

function deferredLlm() {
  let rejectFn: ((err: Error) => void) | null = null;
  let called = false;
  const llm: LlmClientLike = {
    provider: 'gemini',
    complete(_request: LlmCompletionRequest) {
      called = true;
      return new Promise<string>((_resolve, reject) => {
        rejectFn = reject;
      });
    },
  };
  return {
    llm,
    wasCalled: () => called,
    reject: (err: Error) => {
      if (!rejectFn) throw new Error('LLM was not called yet');
      rejectFn(err);
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('Phase 7 integration — async ball commentary, template fallback & WS delivery', () => {
  let prisma: PrismaClient;
  let config: ReturnType<typeof parseConfig>;

  beforeAll(async () => {
    prisma = createTestPrisma();
    await prisma.$connect();
    config = parseConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: 'commentary-test',
      SIMULATOR_ENABLED: 'false',
      LLM_PROVIDER: 'local',
    });
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await ensureDemoMatch(prisma);
  });

  afterEach(async () => {
    // Nothing global to tear down between tests; each test owns its simulator.
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function harness(llm: LlmClientLike | null) {
    const backend = new MemoryRealtimeBackend();
    const events: CapturedEvent[] = [];
    const unsubscribe = await backend.subscribe(matchChannel('demo'), (raw) => {
      events.push(JSON.parse(raw) as CapturedEvent);
    });
    const commentaryService = new CommentaryService({
      prisma,
      config,
      backend,
      logger: silentLogger,
      llm,
    });
    const simulator = new Simulator({
      prisma,
      config,
      backend,
      logger: silentLogger,
      hooks: { onBall: (info) => commentaryService.handleBall(info) },
    });
    await simulator.start({ scheduleTicks: false });
    return {
      backend,
      events,
      simulator,
      stop: async () => {
        await simulator.stop();
        unsubscribe();
      },
    };
  }

  it('publishes a template commentary line after the ball, persists it and keeps it grounded', async () => {
    const h = await harness(null);
    try {
      const tick = await h.simulator.tickOnce();
      await waitFor(() => h.events.some((event) => event.type === 'commentary'));

      const ballIndex = h.events.findIndex((event) => event.type === 'ball');
      const commentaryIndex = h.events.findIndex((event) => event.type === 'commentary');
      expect(ballIndex).toBeGreaterThanOrEqual(0);
      expect(commentaryIndex).toBeGreaterThan(ballIndex);

      const ballEvent = h.events[ballIndex] as MatchEventEnvelope<BallEventData>;
      expect(ballEvent.seq).toBe(1);
      expect(tick.seq).toBe(1);

      const commentaryEvent = h.events[commentaryIndex];
      expect(commentaryEvent.seq).toBe(1);
      expect(commentaryEvent.matchId).toBe('demo');
      const dto = commentaryEvent.data as CommentaryDTO;
      expect(dto).toMatchObject({ seq: 1, loopNo: 1, source: 'TEMPLATE', status: 'READY' });
      expect(dto.text.length).toBeGreaterThan(5);
      expect(dto.text).not.toContain('\n');
      expect(isGroundedInData(dto.text, buildBallContext(ballEvent.data.ball))).toBe(true);

      const stored = await prisma.ballCommentary.findUnique({
        where: { matchId_ballSeq: { matchId: 'demo', ballSeq: 1 } },
      });
      expect(stored).toMatchObject({
        status: 'READY',
        source: 'TEMPLATE',
        text: dto.text,
        loopNo: 1,
      });
    } finally {
      await h.stop();
    }
  });

  it('uses a grounded AI line from only that delivery when the LLM succeeds', async () => {
    let receivedContext: Record<string, unknown> | null = null;
    const llm: LlmClientLike = {
      provider: 'gemini',
      async complete(request: LlmCompletionRequest) {
        const context = JSON.parse(request.user) as Record<string, unknown>;
        receivedContext = context;
        return `${context.striker} works ${context.bowler} away for ${context.runsOffBat}.`;
      },
    };
    const h = await harness(llm);
    try {
      await h.simulator.tickOnce();
      await waitFor(() => h.events.some((event) => event.type === 'commentary'));

      const ballEvent = h.events.find((event) => event.type === 'ball') as MatchEventEnvelope<BallEventData>;
      const commentaryEvent = h.events.find((event) => event.type === 'commentary')!;
      const dto = commentaryEvent.data as CommentaryDTO;
      expect(receivedContext).not.toBeNull();
      const context = receivedContext as unknown as {
        striker: string;
        bowler: string;
        runsOffBat: number;
      };
      expect(dto).toMatchObject({ seq: 1, source: 'AI', status: 'READY' });
      expect(dto.text).toBe(
        `${context.striker} works ${context.bowler} away for ${context.runsOffBat}.`,
      );
      expect(isGroundedInData(dto.text, buildBallContext(ballEvent.data.ball))).toBe(true);

      const stored = await prisma.ballCommentary.findUniqueOrThrow({
        where: { matchId_ballSeq: { matchId: 'demo', ballSeq: 1 } },
      });
      expect(stored.source).toBe('AI');
      expect(stored.status).toBe('READY');
    } finally {
      await h.stop();
    }
  });

  it('never waits for a slow LLM before resolving the ball tick, then falls back on failure', async () => {
    const pending = deferredLlm();
    const h = await harness(pending.llm);
    try {
      const tick = await h.simulator.tickOnce();
      expect(tick.seq).toBe(1);
      await waitFor(() => pending.wasCalled());
      await waitFor(() => h.events.some((event) => event.type === 'ball'));

      // The LLM promise is still unresolved, yet the ball has already been delivered.
      expect(h.events.filter((event) => event.type === 'commentary')).toHaveLength(0);
      const pendingRow = await prisma.ballCommentary.findUnique({
        where: { matchId_ballSeq: { matchId: 'demo', ballSeq: 1 } },
      });
      expect(pendingRow?.status).toBe('PENDING');

      pending.reject(new LlmError('TIMEOUT', 'simulated timeout'));
      await waitFor(() => h.events.some((event) => event.type === 'commentary'));

      const ballIndex = h.events.findIndex((event) => event.type === 'ball');
      const commentaryIndex = h.events.findIndex((event) => event.type === 'commentary');
      expect(commentaryIndex).toBeGreaterThan(ballIndex);
      const dto = h.events[commentaryIndex].data as CommentaryDTO;
      expect(dto).toMatchObject({ seq: 1, source: 'TEMPLATE', status: 'READY' });
      expect(dto.text.length).toBeGreaterThan(5);

      const stored = await prisma.ballCommentary.findUniqueOrThrow({
        where: { matchId_ballSeq: { matchId: 'demo', ballSeq: 1 } },
      });
      expect(stored).toMatchObject({ status: 'READY', source: 'TEMPLATE', text: dto.text });
    } finally {
      await h.stop();
    }
  });

  it('rejects an AI line containing numbers absent from the ball and uses the template', async () => {
    const llm: LlmClientLike = {
      provider: 'gemini',
      async complete() {
        return 'What a monstrous 999-run strike that is!';
      },
    };
    const h = await harness(llm);
    try {
      await h.simulator.tickOnce();
      await waitFor(() => h.events.some((event) => event.type === 'commentary'));

      const commentaryEvent = h.events.find((event) => event.type === 'commentary')!;
      const dto = commentaryEvent.data as CommentaryDTO;
      expect(dto.source).toBe('TEMPLATE');
      expect(dto.text).not.toContain('999');

      const ballEvent = h.events.find((event) => event.type === 'ball') as MatchEventEnvelope<BallEventData>;
      expect(isGroundedInData(dto.text, buildBallContext(ballEvent.data.ball))).toBe(true);
      const stored = await prisma.ballCommentary.findUniqueOrThrow({
        where: { matchId_ballSeq: { matchId: 'demo', ballSeq: 1 } },
      });
      expect(stored.source).toBe('TEMPLATE');
      expect(stored.text).not.toContain('999');
    } finally {
      await h.stop();
    }
  });
});
