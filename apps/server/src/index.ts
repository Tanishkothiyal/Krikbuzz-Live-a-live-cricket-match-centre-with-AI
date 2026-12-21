import { PrismaClient } from '@prisma/client';
import { createApp } from './app';
import { loadConfig } from './env';
import { createLogger } from './lib/logger';
import { createAuthMiddleware } from './middleware/auth';
import { AuthService } from './modules/auth/auth.service';
import { MatchService } from './modules/matches/match.service';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const prisma = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  await prisma.$connect();
  const auth = new AuthService(prisma, config, logger);
  await auth.seedAdmin();
  const authMiddleware = createAuthMiddleware(auth);
  const matchService = new MatchService(prisma, config);
  const app = createApp({ prisma, config, logger, auth, authMiddleware, matchService });
  const server = app.listen(config.PORT, () => {
    logger.info('krikbuzz api listening', { port: config.PORT, instanceId: config.INSTANCE_ID });
  });
  const shutdown = async () => {
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
