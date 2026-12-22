import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaClient } from '@prisma/client';
import { createApp } from './app';
import { loadConfig, type AppConfig } from './env';
import { createLogger, silentLogger, type Logger } from './lib/logger';
import { createAuthMiddleware } from './middleware/auth';
import { AuthService } from './modules/auth/auth.service';
import { AskService } from './modules/ai/ask.service';
import { createLlmClient } from './modules/ai/llm.client';
import { SummaryService } from './modules/ai/summary.service';
import { ChatService } from './modules/chat/chat.service';
import { ModerationService } from './modules/chat/moderation';
import { CommentaryService } from './modules/commentary/commentary.service';
import { LiveHub } from './modules/live/ws-hub';
import { ensureDemoMatch, MatchService } from './modules/matches/match.service';
import { PredictionService } from './modules/predictions/prediction.service';
import { Simulator } from './modules/simulator/simulator';
import {
  MemoryRealtimeBackend,
  RedisRealtimeBackend,
  createMemoryHub,
  type RealtimeBackend,
} from './realtime';

export interface CreateServerOptions {
  env?: Record<string, unknown>;
  prisma?: PrismaClient;
  backend?: RealtimeBackend;
  logger?: Logger;
  /** Override simulator auto-start for tests. */
  simulator?: { enabled?: boolean; scheduleTicks?: boolean };
  /** Skip seeding the admin (useful for tests that manage users themselves). */
  skipAdminSeed?: boolean;
}

export interface KrikbuzzServer {
  app: ReturnType<typeof createApp>;
  httpServer: HttpServer;
  config: AppConfig;
  prisma: PrismaClient;
  backend: RealtimeBackend;
  logger: Logger;
  auth: AuthService;
  authMiddleware: ReturnType<typeof createAuthMiddleware>;
  matchService: MatchService;
  predictionService: PredictionService;
  chatService: ChatService;
  askService: AskService;
  summaryService: SummaryService;
  commentaryService: CommentaryService;
  simulator: Simulator;
  hub: LiveHub;
  started: boolean;
  start(): Promise<void>;
  listen(port?: number, host?: string): Promise<{ port: number; url: string; wsUrl: string }>;
  close(): Promise<void>;
}

export async function createKrikbuzzServer(options: CreateServerOptions = {}): Promise<KrikbuzzServer> {
  const config = loadConfig(options.env ?? {});
  const logger = options.logger ?? createLogger(config.LOG_LEVEL);
  const prisma = options.prisma ?? new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  const ownsPrisma = !options.prisma;
  const backend =
    options.backend ??
    (await RedisRealtimeBackend.create({ url: config.REDIS_URL, logger: logger.child({ component: 'redis' }) }));
  const ownsBackend = !options.backend;

  const auth = new AuthService(prisma, config, logger.child({ component: 'auth' }));
  const authMiddleware = createAuthMiddleware(auth);
  const matchService = new MatchService(prisma, config);
  const predictionService = new PredictionService(prisma, matchService);
  const llm = createLlmClient(config, logger.child({ component: 'llm' }));
  const moderation = new ModerationService(
    llm,
    config,
    logger.child({ component: 'moderation' }),
  );
  const chatService = new ChatService({
    prisma,
    config,
    logger: logger.child({ component: 'chat' }),
    matchService,
    backend,
    moderation,
  });
  const commentaryService = new CommentaryService({
    prisma,
    config,
    backend,
    logger: logger.child({ component: 'commentary' }),
    llm,
  });
  const askService = new AskService({
    prisma,
    config,
    logger: logger.child({ component: 'ask' }),
    matchService,
    llm,
  });
  const summaryService = new SummaryService({
    prisma,
    config,
    logger: logger.child({ component: 'summary' }),
    matchService,
    llm,
  });

  const simulator = new Simulator({
    prisma,
    config,
    backend,
    logger,
    hooks: {
      onBall: (info) => commentaryService.handleBall(info),
    },
  });
  const hub = new LiveHub({ matchService, backend, config, logger });
  const app = createApp({
    prisma,
    config,
    logger,
    auth,
    authMiddleware,
    matchService,
    predictionService,
    backend,
    chatService,
    askService,
    summaryService,
    simulator,
  });
  const httpServer = createHttpServer(app);

  let started = false;
  let listening = false;

  const instance: KrikbuzzServer = {
    app,
    httpServer,
    config,
    prisma,
    backend,
    logger,
    auth,
    authMiddleware,
    matchService,
    predictionService,
    chatService,
    askService,
    summaryService,
    commentaryService,
    simulator,
    hub,
    get started() {
      return started;
    },
    async start() {
      if (started) return;
      await prisma.$connect();
      await ensureDemoMatch(prisma);
      if (!options.skipAdminSeed) await auth.seedAdmin();
      await hub.attach(httpServer);
      started = true;
      const enabled = options.simulator?.enabled ?? config.SIMULATOR_ENABLED;
      if (enabled) {
        await simulator.start({ scheduleTicks: options.simulator?.scheduleTicks ?? true });
      }
    },
    async listen(port = config.PORT, host = '0.0.0.0') {
      if (!started) await instance.start();
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        httpServer.once('error', onError);
        httpServer.listen(port, host, () => {
          httpServer.off('error', onError);
          resolve();
        });
      });
      listening = true;
      const address = httpServer.address() as AddressInfo;
      const actualPort = address.port;
      const displayHost = host === '0.0.0.0' ? 'localhost' : host;
      return {
        port: actualPort,
        url: `http://${displayHost}:${actualPort}`,
        wsUrl: `ws://${displayHost}:${actualPort}/ws`,
      };
    },
    async close() {
      await simulator.stop();
      await hub.close();
      if (listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
        listening = false;
      }
      if (ownsBackend) await backend.close();
      if (ownsPrisma) await prisma.$disconnect();
      started = false;
    },
  };
  return instance;
}

/** In-memory test helper: one shared hub so multiple servers can talk to each other. */
export function createMemoryBackend(): RealtimeBackend {
  return new MemoryRealtimeBackend(createMemoryHub());
}

export { silentLogger };
