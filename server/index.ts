import { buildApp } from './app';
import { purgeExpiredSessions } from './auth';
import { loadConfig } from './config';
import { createPool, migrate } from './db';
import { VerifyPool } from './verifyPool';

/** Process entry: config → database (migrated) → verify workers → HTTP. Shuts down cleanly on SIGTERM/SIGINT. */
async function main() {
  const config = loadConfig();
  const db = createPool(config.databaseUrl, config.dbPoolSize);
  const applied = await migrate(db);
  const pool = new VerifyPool(config.verifyWorkers);
  const app = await buildApp({ config, db, pool });
  if (applied.length) app.log.info({ applied }, 'database migrated');

  const purge = setInterval(() => void purgeExpiredSessions(db).catch((err) => app.log.warn(err, 'session purge failed')), 3_600_000);
  purge.unref();

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'shutting down');
    // Stop accepting connections and let in-flight requests finish, then release workers and the DB.
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    clearInterval(purge);
    await app.close();
    await pool.close();
    await db.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
