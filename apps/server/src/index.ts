import { loadConfig } from './env';
import { createLogger } from './lib/logger';
import { createKrikbuzzServer } from './server';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL).child({ instanceId: config.INSTANCE_ID });
  const instance = await createKrikbuzzServer({ logger });
  const { port, url, wsUrl } = await instance.listen(config.PORT);
  logger.info('krikbuzz api listening', { port, url, wsUrl, simulator: config.SIMULATOR_ENABLED });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });
    try {
      await instance.close();
    } catch (err) {
      logger.error('shutdown error', { error: err instanceof Error ? err.message : String(err) });
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
