/**
 * 50-client WebSocket fan-out load test.
 *
 * Embedded mode (default, no external services needed):
 *   npm run test:load -w @krikbuzz/server
 *   Starts a throwaway PostgreSQL (embedded-postgres, migrations applied),
 *   an in-process API server and the simulator (fast 500 ms ticks), then
 *   connects 50 WebSocket clients and measures ball-event delivery latency.
 *
 * External mode (e.g. against Docker Compose):
 *   LOAD_WS_URL=ws://localhost:8080/ws LOAD_BALLS=6 LOAD_TIMEOUT_MS=45000 \
 *     npm run test:load -w @krikbuzz/server
 *
 * Metrics reported: samples, min/mean/p50/p95/p99/max latency in ms,
 * per-client ball counts, gaps, duplicates, errors and throughput.
 *
 * Reconnect check (also always run by default): after the latency phase, 10
 * clients are dropped, balls keep flowing to the remaining 40, then the 10
 * reconnect with `&since=<lastSeq>` and every replayed + live ball is verified
 * for missing, duplicate, out-of-order sequence numbers and caught_up shape.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import EmbeddedPostgres from 'embedded-postgres';
import { WebSocket } from 'ws';
import { MemoryRealtimeBackend } from '../../src/realtime';
import { createKrikbuzzServer, type KrikbuzzServer } from '../../src/server';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = path.join(serverDir, '.data');
const pgDir = path.join(dataDir, 'pg-load');

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

const CLIENTS = envInt('LOAD_CLIENTS', 50);
const TARGET_BALLS = envInt('LOAD_BALLS', 6);
const TIMEOUT_MS = envInt('LOAD_TIMEOUT_MS', 45000);
const TICK_MS = envInt('LOAD_TICK_MS', 500);
const MATCH_ID = process.env.LOAD_MATCH_ID ?? 'demo';
const EXTERNAL_WS_BASE = process.env.LOAD_WS_URL?.trim();
const PG_PORT = envInt('LOAD_PG_PORT', 55433);
const RECONNECT_CLIENTS = Math.min(envInt('LOAD_RECONNECT_CLIENTS', 10), Math.max(0, CLIENTS - 1));
const RECONNECT_GAP_BALLS = envInt('LOAD_RECONNECT_GAP_BALLS', 2);
const RECONNECT_TIMEOUT_MS = envInt('LOAD_RECONNECT_TIMEOUT_MS', 20000);

interface Envelope {
  type: string;
  seq?: number;
  ts: string;
  data?: Record<string, unknown>;
}

interface ClientMetrics {
  index: number;
  ready: boolean;
  balls: number;
  gaps: number;
  duplicates: number;
  errors: string[];
  latencies: number[];
  lastSeq: number;
  commentates: number;
}

class LoadClient {
  readonly metrics: ClientMetrics = {
    index: 0,
    ready: false,
    balls: 0,
    gaps: 0,
    duplicates: 0,
    errors: [],
    latencies: [],
    lastSeq: 0,
    commentates: 0,
  };
  private ws: WebSocket | null = null;
  private resolveReady!: () => void;
  private rejectReady!: (err: Error) => void;
  private resolveDone!: () => void;
  private rejectDone!: (err: Error) => void;
  readonly ready: Promise<void>;
  readonly done: Promise<void>;

  constructor(
    private readonly url: string,
    index: number,
    private readonly targetBalls: number,
  ) {
    this.metrics.index = index;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.done = new Promise<void>((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });
  }

  connect(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    let settled = false;

    ws.on('message', (raw) => {
      let event: Envelope;
      try {
        event = JSON.parse(raw.toString()) as Envelope;
      } catch {
        this.metrics.errors.push('invalid-json');
        return;
      }
      if (!event || typeof event.type !== 'string') return;

      if (event.type === 'snapshot') {
        const snapshot = event.data?.snapshot as { lastSeq?: number } | undefined;
        this.metrics.lastSeq = typeof snapshot?.lastSeq === 'number' ? snapshot.lastSeq : 0;
        this.metrics.ready = true;
        if (!settled) {
          settled = true;
          this.resolveReady();
        }
        return;
      }
      if (event.type === 'ball' && typeof event.seq === 'number') {
        const seq = event.seq;
        if (seq <= this.metrics.lastSeq) {
          this.metrics.duplicates += 1;
        } else {
          if (seq !== this.metrics.lastSeq + 1) this.metrics.gaps += 1;
          this.metrics.lastSeq = seq;
        }
        this.metrics.balls += 1;
        const sentAt = Date.parse(event.ts);
        const latency = Number.isFinite(sentAt) ? Math.max(0, Date.now() - sentAt) : NaN;
        if (Number.isFinite(latency)) this.metrics.latencies.push(latency);
        if (this.metrics.balls >= this.targetBalls) this.resolveDone();
        return;
      }
      if (event.type === 'commentary') this.metrics.commentates += 1;
    });

    ws.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      this.metrics.errors.push(message);
      if (!settled) {
        settled = true;
        this.rejectReady(new Error(`client ${this.metrics.index} failed to connect: ${message}`));
      }
    });

    ws.on('close', (code) => {
      if (!settled) {
        settled = true;
        this.rejectReady(new Error(`client ${this.metrics.index} closed before snapshot (${code})`));
      }
      if (this.metrics.balls < this.targetBalls) {
        this.rejectDone(
          new Error(
            `client ${this.metrics.index} closed at ${code} after ${this.metrics.balls}/${this.targetBalls} balls`,
          ),
        );
      }
    });
  }

  close(): void {
    try {
      this.ws?.terminate();
    } catch {
      // Best effort cleanup.
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function snapshotMetrics(metrics: ClientMetrics): ClientMetrics {
  return {
    ...metrics,
    errors: [...metrics.errors],
    latencies: [...metrics.latencies],
  };
}

interface ReconnectClientResult {
  index: number;
  since: number;
  received: number;
  caughtUp: boolean;
  caughtUpLastSeq: number | null;
  caughtUpReplayed: number | null;
  firstSeq: number | null;
  lastSeq: number;
  missing: number[];
  duplicates: number;
  outOfOrder: number;
  errors: string[];
}

function reconnectAndVerify(
  wsUrl: string,
  index: number,
  since: number,
  timeoutMs: number,
): Promise<ReconnectClientResult> {
  return new Promise((resolve) => {
    const seqs: number[] = [];
    const errors: string[] = [];
    let caughtUp = false;
    let caughtUpLastSeq: number | null = null;
    let caughtUpReplayed: number | null = null;
    let settled = false;
    const separator = wsUrl.includes('?') ? '&' : '?';
    const ws = new WebSocket(`${wsUrl}${separator}since=${since}`);

    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.terminate();
      } catch {
        // Best effort cleanup.
      }
      const seen = new Set<number>();
      let duplicates = 0;
      let outOfOrder = 0;
      let highWater = since;
      for (const seq of seqs) {
        if (seen.has(seq)) duplicates += 1;
        seen.add(seq);
        if (seq <= highWater) outOfOrder += 1;
        else highWater = seq;
      }
      const lastSeq = seqs.length > 0 ? seqs[seqs.length - 1] : since;
      const requiredEnd = Math.max(caughtUpLastSeq ?? since, lastSeq);
      const missing: number[] = [];
      for (let seq = since + 1; seq <= requiredEnd; seq += 1) {
        if (!seen.has(seq)) missing.push(seq);
      }
      resolve({
        index,
        since,
        received: seqs.length,
        caughtUp,
        caughtUpLastSeq,
        caughtUpReplayed,
        firstSeq: seqs[0] ?? null,
        lastSeq,
        missing,
        duplicates,
        outOfOrder,
        errors,
      });
    };

    const timer = setTimeout(() => {
      errors.push(`timeout after ${timeoutMs}ms`);
      finish();
    }, timeoutMs);

    ws.on('message', (raw) => {
      let event: Envelope;
      try {
        event = JSON.parse(raw.toString()) as Envelope;
      } catch {
        errors.push('invalid-json');
        return;
      }
      if (event.type === 'ball' && typeof event.seq === 'number') {
        seqs.push(event.seq);
        return;
      }
      if (event.type === 'caught_up') {
        caughtUp = true;
        const data = (event.data ?? {}) as { lastSeq?: unknown; replayedBalls?: unknown };
        if (typeof data.lastSeq === 'number') caughtUpLastSeq = data.lastSeq;
        if (typeof data.replayedBalls === 'number') caughtUpReplayed = data.replayedBalls;
        // Leave a short window so any live ball immediately after caught_up is
        // also checked, then close without waiting for more balls.
        setTimeout(finish, 60);
        return;
      }
      if (event.type === 'error') errors.push('server-error');
    });
    ws.on('error', (err) => {
      errors.push(err instanceof Error ? err.message : String(err));
      finish();
    });
    ws.on('close', (code) => {
      if (!settled && !caughtUp) {
        errors.push(`closed ${code} before caught_up`);
        finish();
      }
    });
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function buildWsUrl(baseOrUrl: string): string {
  const base = baseOrUrl.replace(/\/$/, '');
  if (base.includes('?')) {
    return `${base}&matchId=${encodeURIComponent(MATCH_ID)}`;
  }
  return `${base}?matchId=${encodeURIComponent(MATCH_ID)}`;
}

async function startEmbeddedServer(): Promise<{
  server: KrikbuzzServer;
  wsUrl: string;
  cleanup: () => Promise<void>;
}> {
  mkdirSync(dataDir, { recursive: true });
  rmSync(pgDir, { recursive: true, force: true });
  const pg = new EmbeddedPostgres({
    databaseDir: pgDir,
    user: 'postgres',
    password: 'postgres',
    port: PG_PORT,
    persistent: false,
    onLog: () => {},
    onError: (err: unknown) => console.error('[load embedded-postgres]', err),
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('krikbuzz_load');
  const databaseUrl = `postgresql://postgres:postgres@localhost:${PG_PORT}/krikbuzz_load?schema=public`;

  const prismaCli = path.resolve(serverDir, '../../node_modules/prisma/build/index.js');
  if (!existsSync(prismaCli)) throw new Error(`Prisma CLI not found at ${prismaCli}`);
  const migrate = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
    timeout: 120000,
  });
  if (migrate.status !== 0) {
    await pg.stop().catch(() => {});
    throw new Error(`prisma migrate deploy failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const server = await createKrikbuzzServer({
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
      JWT_SECRET: 'load-test-secret-that-is-long-enough-123456',
      BCRYPT_ROUNDS: '4',
      LOG_LEVEL: 'silent',
      INSTANCE_ID: 'load-test',
      SIMULATOR_ENABLED: 'true',
      SIM_TICK_MS: String(TICK_MS),
      SIM_LOCK_TTL_MS: '5000',
      SIM_LOCK_RENEW_MS: '1000',
      LLM_PROVIDER: 'local',
      WS_HEARTBEAT_MS: '15000',
      WS_MAX_BUFFERED_BYTES: '524288',
    },
    backend: new MemoryRealtimeBackend(),
    skipAdminSeed: true,
  });
  const { wsUrl } = await server.listen(0, '127.0.0.1');
  return {
    server,
    wsUrl,
    cleanup: async () => {
      await server.close().catch(() => {});
      await pg.stop().catch(() => {});
      rmSync(pgDir, { recursive: true, force: true });
    },
  };
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  let cleanup = async () => {};
  let wsUrl: string;
  let mode: string;

  if (EXTERNAL_WS_BASE) {
    wsUrl = buildWsUrl(EXTERNAL_WS_BASE);
    mode = `external (${wsUrl})`;
  } else {
    const embedded = await startEmbeddedServer();
    cleanup = embedded.cleanup;
    wsUrl = buildWsUrl(embedded.wsUrl);
    mode = `embedded (tick ${TICK_MS} ms, memory fan-out, migrated via prisma migrate deploy)`;
  }

  console.log(`Krikbuzz WebSocket load test — ${CLIENTS} clients × ${TARGET_BALLS} balls, mode: ${mode}`);
  const clients = Array.from({ length: CLIENTS }, (_, index) => new LoadClient(wsUrl, index, TARGET_BALLS));
  const connectedAt = performance.now();
  let failed: Error | null = null;
  try {
    for (const client of clients) client.connect();
    await Promise.race([
      Promise.all(clients.map((client) => client.ready)),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for clients to connect')), Math.min(TIMEOUT_MS, 10000)),
      ),
    ]);
    const readyAt = performance.now();
    console.log(`All ${CLIENTS} clients received snapshot in ${round(readyAt - connectedAt, 1)} ms`);
    await Promise.race([
      Promise.all(clients.map((client) => client.done)),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timed out after ${TIMEOUT_MS} ms waiting for ${TARGET_BALLS} balls`)), TIMEOUT_MS),
      ),
    ]);
  } catch (err) {
    failed = err instanceof Error ? err : new Error(String(err));
  }

  const latencyPhaseFinishedAt = performance.now();
  // Freeze the latency-phase metrics before the reconnect phase keeps balls
  // flowing to the remaining clients.
  const metrics = clients.map((client) => snapshotMetrics(client.metrics));

  interface ReconnectSummary {
    enabled: boolean;
    droppedClients: number;
    droppedAtSeq: number[];
    gapBallsTarget: number;
    gapObserved: boolean;
    connected: number;
    missing: number;
    duplicates: number;
    outOfOrder: number;
    errors: number;
    errorSamples: string[];
    results: ReconnectClientResult[];
  }

  let reconnect: ReconnectSummary | null = null;
  if (RECONNECT_CLIENTS > 0) {
    const dropped = clients.slice(0, RECONNECT_CLIENTS);
    const remaining = clients.slice(RECONNECT_CLIENTS);
    const sinceByIndex = new Map(dropped.map((client) => [client.metrics.index, client.metrics.lastSeq] as const));
    const droppedAtSeq = dropped.map((client) => client.metrics.lastSeq);
    const maxSince = Math.max(...droppedAtSeq);
    const gapBallsTarget = Math.max(1, RECONNECT_GAP_BALLS);

    for (const client of dropped) client.close();
    const targetSeq = maxSince + gapBallsTarget;
    const gapDeadline = Date.now() + RECONNECT_TIMEOUT_MS;
    let gapObserved = false;
    while (remaining.length > 0 && Date.now() < gapDeadline) {
      if (remaining.some((client) => client.metrics.lastSeq >= targetSeq)) {
        gapObserved = true;
        break;
      }
      await sleep(25);
    }

    const reconnectErrors: string[] = [];
    let results: ReconnectClientResult[] = [];
    if (remaining.length === 0) {
      reconnectErrors.push('no remaining clients to advance the ball sequence during disconnect');
    } else if (!gapObserved) {
      reconnectErrors.push(`ball sequence did not advance to ${targetSeq} within ${RECONNECT_TIMEOUT_MS}ms`);
    } else {
      results = await Promise.all(
        dropped.map((client) =>
          reconnectAndVerify(
            wsUrl,
            client.metrics.index,
            sinceByIndex.get(client.metrics.index) ?? 0,
            RECONNECT_TIMEOUT_MS,
          ),
        ),
      );
    }

    for (const result of results) {
      if (!result.caughtUp) reconnectErrors.push(`client ${result.index}: missing caught_up`);
      if (result.caughtUpLastSeq === null || result.caughtUpLastSeq <= result.since) {
        reconnectErrors.push(
          `client ${result.index}: caught_up.lastSeq did not advance (${result.since} -> ${result.caughtUpLastSeq})`,
        );
      }
      if (result.caughtUpReplayed !== null && result.caughtUpReplayed <= 0) {
        reconnectErrors.push(`client ${result.index}: expected replayed balls after disconnect, got 0`);
      }
      if (result.missing.length > 0) {
        reconnectErrors.push(`client ${result.index}: missing seq ${result.missing.slice(0, 10).join(',')}`);
      }
      if (result.duplicates > 0) {
        reconnectErrors.push(`client ${result.index}: ${result.duplicates} duplicate seq`);
      }
      if (result.outOfOrder > 0) {
        reconnectErrors.push(`client ${result.index}: ${result.outOfOrder} out-of-order seq`);
      }
      if (result.errors.length > 0) {
        reconnectErrors.push(`client ${result.index}: ${result.errors.join('; ')}`);
      }
    }

    reconnect = {
      enabled: true,
      droppedClients: dropped.length,
      droppedAtSeq,
      gapBallsTarget,
      gapObserved,
      connected: results.length,
      missing: results.reduce((total, result) => total + result.missing.length, 0),
      duplicates: results.reduce((total, result) => total + result.duplicates, 0),
      outOfOrder: results.reduce((total, result) => total + result.outOfOrder, 0),
      errors: reconnectErrors.length + results.reduce((total, result) => total + result.errors.length, 0),
      errorSamples: [
        ...reconnectErrors,
        ...results.flatMap((result) => result.errors),
      ].slice(0, 5),
      results,
    };
    if (reconnectErrors.length > 0) {
      failed = failed ?? new Error(`Reconnect check failed: ${reconnectErrors.slice(0, 3).join(' | ')}`);
    }
  }

  const finishedAt = performance.now();
  for (const client of clients) client.close();
  await sleep(100);
  await cleanup();

  const latencies = metrics.flatMap((m) => m.latencies).sort((a, b) => a - b);
  const samples = latencies.length;
  const sum = latencies.reduce((total, value) => total + value, 0);
  const ballCounts = metrics.map((m) => m.balls);
  const totalBalls = ballCounts.reduce((total, count) => total + count, 0);
  const gaps = metrics.reduce((total, m) => total + m.gaps, 0);
  const duplicates = metrics.reduce((total, m) => total + m.duplicates, 0);
  const errors = metrics.flatMap((m) => m.errors);
  const durationSec = Math.max(0.001, (latencyPhaseFinishedAt - connectedAt) / 1000);
  const p95 = percentile(latencies, 95);

  const summary = {
    mode,
    clients: CLIENTS,
    targetBallsPerClient: TARGET_BALLS,
    totalBallEventsReceived: totalBalls,
    ballEventsPerClient: {
      min: Math.min(...ballCounts),
      mean: round(totalBalls / CLIENTS),
      max: Math.max(...ballCounts),
    },
    samples,
    latencyMs: {
      min: samples ? round(latencies[0] ?? 0) : 0,
      mean: samples ? round(sum / samples) : 0,
      p50: round(percentile(latencies, 50)),
      p95: round(p95),
      p99: round(percentile(latencies, 99)),
      max: samples ? round(latencies[samples - 1] ?? 0) : 0,
    },
    gaps,
    duplicates,
    clientErrors: errors.length,
    errorSamples: errors.slice(0, 5),
    ballFanoutEventsPerSecond: round(totalBalls / durationSec),
    reconnect,
    wallClockMs: round(finishedAt - startedAt, 1),
  };
  console.log(JSON.stringify(summary, null, 2));

  if (failed) {
    console.error(`Load test failed: ${failed.message}`);
    process.exitCode = 1;
  } else if (samples === 0) {
    console.error('Load test failed: no ball latency samples were collected.');
    process.exitCode = 1;
  } else if (gaps > 0 || duplicates > 0 || errors.length > 0) {
    console.error('Load test failed: sequence gaps, duplicates or client errors were observed.');
    process.exitCode = 1;
  } else if (p95 >= 1000) {
    console.error(`Load test failed: p95 latency ${round(p95)} ms is not below the 1000 ms target.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
