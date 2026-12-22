import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/env';

/**
 * Runs `prisma migrate deploy` with DATABASE_URL loaded through the same
 * env loader as the API (so the repo-root .env works from the workspace dir).
 */
const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prismaCli = path.resolve(serverDir, '../../node_modules/prisma/build/index.js');
if (!existsSync(prismaCli)) {
  console.error(`Prisma CLI not found at ${prismaCli}. Run npm install first.`);
  process.exit(1);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  console.error('Could not load configuration. Copy .env.example to .env and fill in DATABASE_URL.');
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  cwd: serverDir,
  env: { ...process.env, DATABASE_URL: config.DATABASE_URL },
  stdio: 'inherit',
  timeout: 120000,
});
process.exit(result.status ?? 1);
