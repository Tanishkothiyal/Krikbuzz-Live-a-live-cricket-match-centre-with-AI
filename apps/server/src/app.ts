import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { PrismaClient } from '@prisma/client';
import type { AppConfig } from './env';
import type { Logger } from './lib/logger';
import { createErrorHandler, notFoundHandler } from './middleware/error';
import { createAuthMiddleware, type AuthMiddleware } from './middleware/auth';
import { createAuthRouter } from './modules/auth/auth.routes';
import type { AuthService } from './modules/auth/auth.service';
import { createAskRouter } from './modules/ai/ask.routes';
import { AskService } from './modules/ai/ask.service';
import { createLlmClient } from './modules/ai/llm.client';
import { createSummaryRouter } from './modules/ai/summary.routes';
import { SummaryService } from './modules/ai/summary.service';
import { createChatRouter } from './modules/chat/chat.routes';
import { ChatService } from './modules/chat/chat.service';
import { createMatchRouter } from './modules/matches/match.routes';
import { ensureDemoMatch, type MatchService } from './modules/matches/match.service';
import { createLeaderboardRouter, createPredictionRouter } from './modules/predictions/prediction.routes';
import { PredictionService } from './modules/predictions/prediction.service';
import { Simulator } from './modules/simulator/simulator';
import { MemoryRealtimeBackend, type RealtimeBackend } from './realtime';

export interface AppDependencies {
  prisma: PrismaClient;
  config: AppConfig;
  logger: Logger;
  auth: AuthService;
  authMiddleware: AuthMiddleware;
  matchService: MatchService;
  predictionService?: PredictionService;
  backend?: RealtimeBackend;
  chatService?: ChatService;
  askService?: AskService;
  summaryService?: SummaryService;
  simulator?: Simulator;
}

export function createApp(deps: AppDependencies): Express {
  const { prisma, config, logger, auth, authMiddleware, matchService } = deps;
  const backend = deps.backend ?? new MemoryRealtimeBackend();
  const predictionService = deps.predictionService ?? new PredictionService(prisma, matchService);
  const chatService =
    deps.chatService ??
    new ChatService({ prisma, config, logger: logger.child({ component: 'chat' }), matchService, backend });
  const defaultLlm = () =>
    createLlmClient(config, logger.child({ component: 'llm' }));
  const askService =
    deps.askService ??
    new AskService({
      prisma,
      config,
      logger: logger.child({ component: 'ask' }),
      matchService,
      llm: defaultLlm(),
    });
  const summaryService =
    deps.summaryService ??
    new SummaryService({
      prisma,
      config,
      logger: logger.child({ component: 'summary' }),
      matchService,
      llm: defaultLlm(),
    });
  const simulator =
    deps.simulator ??
    new Simulator({
      prisma,
      config,
      backend,
      logger: logger.child({ component: 'simulator' }),
    });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: false }));
  app.use(
    cors({
      origin: config.WEB_ORIGIN.split(',').map((origin) => origin.trim()),
      credentials: false,
    }),
  );
  app.use(express.json({ limit: '16kb' }));

  const health = (_req: express.Request, res: express.Response) => {
    res.json({ status: 'ok', service: 'krikbuzz-api', instanceId: config.INSTANCE_ID, time: new Date().toISOString() });
  };
  app.get('/health', health);
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter(auth, authMiddleware));
  app.use('/api/matches/:matchId/predictions', createPredictionRouter(predictionService, authMiddleware));
  app.use('/api/matches/:matchId/leaderboard', createLeaderboardRouter(predictionService, authMiddleware));
  app.use('/api/matches/:matchId/chat', createChatRouter(chatService, authMiddleware));
  app.use('/api/matches/:matchId/ask', createAskRouter(askService, authMiddleware));
  app.use('/api/matches/:matchId/summary', createSummaryRouter(summaryService));

  // Admin-only contract endpoint: safe while the scheduled simulator is running
  // because ticks are serialised by the per-match advisory lock and coalesced
  // in-process; concurrent calls cannot create duplicate sequence numbers.
  app.post(
    '/api/matches/:matchId/simulate',
    authMiddleware.requireAuth,
    authMiddleware.requireRole('ADMIN'),
    async (req, res) => {
      const matchId = String(req.params.matchId);
      matchService.getMatchDef(matchId);
      await ensureDemoMatch(prisma);
      const tick = await simulator.forceTick();
      res.json({
        ok: true,
        seq: tick.seq,
        loopNo: tick.loopNo,
        innings: tick.innings,
        overNo: tick.overNo,
        ball: tick.ballEvent.data.ball,
      });
    },
  );

  app.use('/api/matches', createMatchRouter(matchService));

  // Admin-only diagnostic endpoint. Also proves role enforcement for every
  // admin surface added later.
  app.get('/api/admin/status', authMiddleware.requireAuth, authMiddleware.requireRole('ADMIN'), async (_req, res) => {
    const [users, admins] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { role: 'ADMIN' } }),
    ]);
    res.json({
      instanceId: config.INSTANCE_ID,
      role: 'ADMIN',
      counts: { users, admins },
      time: new Date().toISOString(),
    });
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
