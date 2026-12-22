import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../src/env';
import { createLogger } from '../src/lib/logger';
import { AuthService } from '../src/modules/auth/auth.service';
import { ensureDemoMatch } from '../src/modules/matches/match.service';

/**
 * Idempotent seed: creates the demo match row/state/loop and (when
 * ADMIN_EMAIL + ADMIN_PASSWORD are set) the admin account. Run after
 * `prisma migrate deploy`.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL).child({ component: 'seed' });
  const prisma = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  try {
    await prisma.$connect();
    await ensureDemoMatch(prisma);
    const auth = new AuthService(prisma, config, logger);
    const admin = await auth.seedAdmin();
    console.log(
      admin
        ? `Seeded demo match and admin "${admin.username}" (${admin.email}).`
        : 'Seeded demo match. Set ADMIN_EMAIL and ADMIN_PASSWORD to seed an admin account.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
