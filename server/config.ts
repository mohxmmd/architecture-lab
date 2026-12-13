import { z } from 'zod';

/** Server settings, all from environment variables, validated once at startup. */
const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // 0.0.0.0 for containers; .env sets 127.0.0.1 so a dev server is not reachable from the LAN.
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DATABASE_URL: z.string().url({ message: 'DATABASE_URL must be a postgres:// URL' }),
  /** Max pooled connections to Postgres. */
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  /** Set to "false" only for local HTTP; production cookies must be Secure. */
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Directory of the built web app to serve (same origin as the API). Empty: API only. */
  STATIC_DIR: z.string().default(''),
  /** Concurrent server-side verifications (each is ~1 s of CPU in a worker thread). */
  VERIFY_WORKERS: z.coerce.number().int().min(1).max(16).default(2),
  /** Behind a reverse proxy / load balancer, trust X-Forwarded-* so rate limits see real client IPs. */
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid server configuration:\n${issues}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    dbPoolSize: e.DB_POOL_SIZE,
    cookieSecure: e.COOKIE_SECURE ? e.COOKIE_SECURE === 'true' : e.NODE_ENV === 'production',
    sessionTtlMs: e.SESSION_TTL_DAYS * 86_400_000,
    staticDir: e.STATIC_DIR,
    verifyWorkers: e.VERIFY_WORKERS,
    trustProxy: e.TRUST_PROXY === 'true',
    logLevel: e.LOG_LEVEL,
  };
}
