import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

function loadDotEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '../.env'),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        process.loadEnvFile(file);
      } catch {
        // Ignore malformed/unreadable .env; explicit env vars still win.
      }
      break;
    }
  }
}

const bool = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null || value === '') return undefined;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}, z.boolean());

const int = (fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(
    (value) => (value === undefined || value === null || value === '' ? undefined : Number(value)),
    z.number().int().min(min).max(max).default(fallback),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000, 1, 65535),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16).default('dev-only-jwt-secret-change-me-please'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  BCRYPT_ROUNDS: int(12, 4, 15),
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_USERNAME: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  SIMULATOR_ENABLED: bool.default(true),
  SIM_TICK_MS: int(2500, 50, 60000),
  SIM_LOCK_TTL_MS: int(3000, 200, 60000),
  SIM_LOCK_RENEW_MS: int(750, 50, 30000),
  INSTANCE_ID: z.string().optional(),
  WS_HEARTBEAT_MS: int(15000, 50, 120000),
  WS_MAX_BUFFERED_BYTES: int(524288, 64, 50 * 1024 * 1024),
  CHAT_RATE_LIMIT: int(5, 1, 1000),
  CHAT_RATE_WINDOW_MS: int(10000, 100, 3600000),
  LLM_PROVIDER: z.enum(['gemini', 'groq', 'local']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.0-flash'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.1-8b-instant'),
  LLM_TIMEOUT_MS: int(4000, 100, 60000),
  COMMENTARY_TIMEOUT_MS: int(2500, 100, 60000),
  MODERATION_TIMEOUT_MS: int(2500, 100, 60000),
});

export type AppConfig = ReturnType<typeof parseConfig>;

export function parseConfig(raw: Record<string, unknown>) {
  const parsed = envSchema.parse(raw);
  if (parsed.NODE_ENV === 'production' && parsed.JWT_SECRET.startsWith('dev-only')) {
    throw new Error('JWT_SECRET must be set to a strong secret in production');
  }
  const instanceId =
    parsed.INSTANCE_ID && parsed.INSTANCE_ID.trim().length > 0
      ? parsed.INSTANCE_ID.trim()
      : `api-${randomUUID().slice(0, 8)}`;
  return {
    ...parsed,
    INSTANCE_ID: instanceId,
    isProduction: parsed.NODE_ENV === 'production',
    isTest: parsed.NODE_ENV === 'test',
  };
}

export function loadConfig(overrides: Record<string, unknown> = {}): AppConfig {
  if (!('DATABASE_URL' in overrides)) loadDotEnv();
  return parseConfig({ ...process.env, ...overrides });
}
