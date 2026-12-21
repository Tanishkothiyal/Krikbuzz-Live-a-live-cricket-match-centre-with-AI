import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stateFile = path.join(serverDir, '.data', 'test-db.json');

export function getTestDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  if (existsSync(stateFile)) {
    const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { databaseUrl: string };
    return state.databaseUrl;
  }
  throw new Error('Test database not initialised. Run tests through Vitest so tests/global-setup.ts can start it.');
}

export function createTestPrisma(): PrismaClient {
  return new PrismaClient({ datasourceUrl: getTestDatabaseUrl() });
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "InningsSummary", "ChatMessage", "Prediction", "BallCommentary", "Ball", "MatchLoop", "MatchState", "Match", "User" RESTART IDENTITY CASCADE',
  );
}
