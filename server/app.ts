import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { mergeProgress, sanitizeProgress } from '../src/persistence/progressData';
import { createSession, deleteSession, dummyHash, hashPassword, sessionUser, verifyPassword, type SessionUser } from './auth';
import type { Config } from './config';
import type { Db } from './db';
import { DesignError, sanitizeDesign } from './verify';
import { BusyError, type VerifyPool } from './verifyPool';

export const SESSION_COOKIE = 'al_session';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const Email = z.string().trim().toLowerCase().max(254).email('Enter a valid email address.');
const Password = z.string().min(8, 'Use at least 8 characters.').max(200);
const DisplayName = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters.')
  .max(32, 'Use at most 32 characters.')
  .regex(/^[\p{L}\p{N} _.-]+$/u, 'Letters, numbers, spaces, dots, dashes and underscores only.');
const ScenarioId = z.string().min(1).max(64);

const publicUser = (u: SessionUser) => ({ id: u.id, email: u.email, displayName: u.displayName });

export interface AppDeps {
  config: Config;
  db: Db;
  pool: VerifyPool;
}

export async function buildApp({ config, db, pool }: AppDeps) {
  const app = Fastify({
    logger: config.env === 'test' ? false : { level: config.logLevel, redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
    bodyLimit: 512 * 1024,
    trustProxy: config.trustProxy,
  });

  // JSON bodies only: a cross-site <form> can send text/plain or urlencoded, never application/json.
  app.removeContentTypeParser('text/plain');

  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });

  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    // CSRF: browsers send Origin on cross-site requests; a mutating call must come from this site.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      const host = req.headers['x-forwarded-host'] && config.trustProxy ? String(req.headers['x-forwarded-host']) : req.headers.host;
      let originHost = '';
      try {
        originHost = new URL(req.headers.origin).host;
      } catch {
        /* malformed Origin */
      }
      if (originHost !== host) throw new HttpError(403, 'Cross-site request refused.');
    }
    const token = req.cookies[SESSION_COOKIE];
    if (token) req.user = await sessionUser(db, token);
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Content-Security-Policy', "frame-ancestors 'none'");
    if (config.cookieSecure) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request.', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof DesignError) return reply.status(422).send({ error: err.message });
    if (err instanceof BusyError) return reply.header('Retry-After', '5').status(503).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server.' });
  });

  const requireUser = (req: FastifyRequest): SessionUser => {
    if (!req.user) throw new HttpError(401, 'Sign in first.');
    return req.user;
  };

  const startSession = async (reply: FastifyReply, userId: string) => {
    const { token, expires } = await createSession(db, userId, config.sessionTtlMs);
    reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
  };

  const authLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  // ---------- Health ----------
  app.get('/api/health', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false, error: 'database unavailable' });
    }
  });

  // ---------- Accounts ----------
  app.post('/api/auth/register', authLimit, async (req, reply) => {
    const body = z.object({ email: Email, password: Password, displayName: DisplayName }).parse(req.body);
    const hash = await hashPassword(body.password);
    try {
      const r = await db.query<{ id: string }>('INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id', [body.email, body.displayName, hash]);
      await startSession(reply, r.rows[0].id);
      return reply.status(201).send({ user: { id: r.rows[0].id, email: body.email, displayName: body.displayName } });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
      throw err;
    }
  });

  app.post('/api/auth/login', authLimit, async (req, reply) => {
    const body = z.object({ email: Email, password: z.string().max(200) }).parse(req.body);
    const r = await db.query<{ id: string; email: string; display_name: string; password_hash: string }>('SELECT id, email, display_name, password_hash FROM users WHERE lower(email) = $1', [body.email]);
    const row = r.rows[0];
    // Verify against a dummy hash when the account does not exist, so timing does not reveal which emails are registered.
    const ok = await verifyPassword(body.password, row?.password_hash ?? (await dummyHash()));
    if (!row || !ok) throw new HttpError(401, 'Wrong email or password.');
    await startSession(reply, row.id);
    return { user: { id: row.id, email: row.email, displayName: row.display_name } };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/auth/me', async (req) => ({ user: req.user ? publicUser(req.user) : null }));

  app.post('/api/auth/delete-account', authLimit, async (req, reply) => {
    const user = requireUser(req);
    const body = z.object({ password: z.string().max(200) }).parse(req.body);
    const r = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!r.rows[0] || !(await verifyPassword(body.password, r.rows[0].password_hash))) throw new HttpError(401, 'Wrong password.');
    // Sessions, progress and submissions cascade; share links stay but lose their author.
    await db.query('DELETE FROM users WHERE id = $1', [user.id]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.status(204).send();
  });

  // ---------- Cloud save ----------
  app.get('/api/progress', async (req) => {
    const user = requireUser(req);
    const r = await db.query<{ data: unknown; updated_at: Date }>('SELECT data, updated_at FROM progress WHERE user_id = $1', [user.id]);
    return { data: sanitizeProgress(r.rows[0]?.data ?? null), updatedAt: r.rows[0]?.updated_at ?? null };
  });

  // The client sends its local progress; the server merges it with what it has (never overwrites) and returns the result.
  app.put('/api/progress', async (req) => {
    const user = requireUser(req);
    const incoming = sanitizeProgress(z.object({ data: z.unknown() }).parse(req.body).data);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query<{ data: unknown }>('SELECT data FROM progress WHERE user_id = $1 FOR UPDATE', [user.id]);
      const merged = r.rows[0] ? mergeProgress(sanitizeProgress(r.rows[0].data), incoming) : incoming;
      await client.query(
        `INSERT INTO progress (user_id, data, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [user.id, merged],
      );
      await client.query('COMMIT');
      return { data: merged };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  app.delete('/api/progress', async (req, reply) => {
    const user = requireUser(req);
    await db.query('DELETE FROM progress WHERE user_id = $1', [user.id]);
    return reply.status(204).send();
  });

  // ---------- Verified submissions & leaderboards ----------
  app.post('/api/submissions', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = requireUser(req);
    const body = z.object({ scenarioId: ScenarioId, design: z.unknown() }).parse(req.body);
    // The browser's own numbers are ignored: the server re-runs the simulation on the design.
    const { design, result } = await pool.run(body.scenarioId, body.design);
    const r = await db.query<{ id: string }>(
      `INSERT INTO submissions (user_id, scenario_id, design, passed, score, cost, stars, availability, p99_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [user.id, body.scenarioId, design, result.passed, result.score, result.cost, result.stars, result.availability, result.p99Ms],
    );
    return reply.status(201).send({ id: r.rows[0].id, ...result });
  });

  app.get('/api/leaderboards/:scenarioId', async (req) => {
    const { scenarioId } = z.object({ scenarioId: ScenarioId }).parse(req.params);
    const q = z.object({ by: z.enum(['cost', 'score']).default('cost'), limit: z.coerce.number().int().min(1).max(50).default(10) }).parse(req.query);
    // Each player's best passing design, then ranked. Cheapest first breaks ties by score, and vice versa.
    const best = q.by === 'cost' ? 's.cost ASC, s.score DESC, s.created_at ASC' : 's.score DESC, s.cost ASC, s.created_at ASC';
    const rank = q.by === 'cost' ? 'cost ASC, score DESC, created_at ASC' : 'score DESC, cost ASC, created_at ASC';
    const r = await db.query<{ rank: string; user_id: string; display_name: string; cost: number; score: number; stars: number; created_at: Date; total: string }>(
      `WITH best AS (
         SELECT DISTINCT ON (s.user_id) s.user_id, u.display_name, s.cost, s.score, s.stars, s.created_at
         FROM submissions s JOIN users u ON u.id = s.user_id
         WHERE s.scenario_id = $1 AND s.passed
         ORDER BY s.user_id, ${best}
       ), ranked AS (
         SELECT *, row_number() OVER (ORDER BY ${rank}) AS rank, count(*) OVER () AS total FROM best
       )
       SELECT * FROM ranked WHERE rank <= $2 OR user_id = $3 ORDER BY rank`,
      [scenarioId, q.limit, req.user?.id ?? null],
    );
    const entries = r.rows.map((x) => ({ rank: Number(x.rank), displayName: x.display_name, cost: x.cost, score: x.score, stars: x.stars, at: x.created_at, isYou: x.user_id === req.user?.id }));
    return { by: q.by, total: Number(r.rows[0]?.total ?? 0), entries: entries.filter((e) => e.rank <= q.limit), you: entries.find((e) => e.isYou) ?? null };
  });

  // ---------- Share links ----------
  app.post('/api/shares', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ design: z.unknown(), scenarioId: ScenarioId.optional(), title: z.string().trim().max(80).optional() }).parse(req.body);
    const design = sanitizeDesign(body.design, body.scenarioId);
    const id = randomBytes(8).toString('base64url');
    await db.query('INSERT INTO shares (id, user_id, scenario_id, title, design) VALUES ($1, $2, $3, $4, $5)', [id, req.user?.id ?? null, body.scenarioId ?? null, body.title || null, design]);
    return reply.status(201).send({ id });
  });

  app.get('/api/shares/:id', async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{6,32}$/, 'Not a share link.') }).parse(req.params);
    const r = await db.query<{ design: unknown; scenario_id: string | null; title: string | null; created_at: Date; display_name: string | null }>(
      'SELECT s.design, s.scenario_id, s.title, s.created_at, u.display_name FROM shares s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = $1',
      [id],
    );
    const row = r.rows[0];
    if (!row) throw new HttpError(404, 'This share link does not exist.');
    return { id, design: row.design, scenarioId: row.scenario_id, title: row.title, author: row.display_name, createdAt: row.created_at };
  });

  // ---------- The web app (same origin as the API) ----------
  const staticRoot = config.staticDir ? resolve(config.staticDir) : '';
  if (staticRoot && existsSync(resolve(staticRoot, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      wildcard: false,
      // Hashed asset files never change; index.html must be revalidated so a deploy shows up.
      setHeaders: (res, path) => res.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || !staticRoot) return reply.status(404).send({ error: 'Not found.' });
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  });

  return app;
}
