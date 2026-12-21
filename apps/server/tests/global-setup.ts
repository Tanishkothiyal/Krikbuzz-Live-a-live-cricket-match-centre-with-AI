import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(serverDir, '.data');
const stateFile = path.join(dataDir, 'test-db.json');
const pgDir = path.join(dataDir, 'pg-test');

function pushSchema(databaseUrl: string): void {
  const prismaCli = path.resolve(serverDir, '../../node_modules/prisma/build/index.js');
  if (!existsSync(prismaCli)) throw new Error(`Prisma CLI not found at ${prismaCli}. Run npm install first.`);
  const result = spawnSync(
    process.execPath,
    [prismaCli, 'db', 'push', '--force-reset', '--skip-generate'],
    {
      cwd: serverDir,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
      timeout: 120000,
    },
  );
  if (result.status !== 0) {
    throw new Error(`prisma db push failed:\n${result.stdout}\n${result.stderr}`);
  }
}

export default async function globalSetup() {
  mkdirSync(dataDir, { recursive: true });
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    if (process.env.KRIKBUZZ_SKIP_DB_PUSH !== '1') pushSchema(external);
    writeFileSync(stateFile, JSON.stringify({ databaseUrl: external, external: true }));
    return;
  }

  rmSync(pgDir, { recursive: true, force: true });
  const port = Number(process.env.TEST_PG_PORT ?? 55432);
  const pg = new EmbeddedPostgres({
    databaseDir: pgDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    onLog: () => {},
    onError: (err: unknown) => console.error('[embedded-postgres]', err),
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('krikbuzz_test');
  const databaseUrl = `postgresql://postgres:postgres@localhost:${port}/krikbuzz_test?schema=public`;
  pushSchema(databaseUrl);
  writeFileSync(stateFile, JSON.stringify({ databaseUrl, external: false, port }));

  return async () => {
    try {
      await pg.stop();
    } catch {
      // Best effort teardown.
    }
    rmSync(stateFile, { force: true });
    rmSync(pgDir, { recursive: true, force: true });
  };
}
