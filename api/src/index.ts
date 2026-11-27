import { startMeiliSync } from './meili';
import { startRankScheduler } from './saas/rank-build';
import app, { bootWarm } from "./app";
import { config } from "./config";
import { migrate } from "./migrate";
import { startKeepWarm } from "./warm";
import { startRetention } from './retention';
import { SELFHOST } from './selfhost/env';
import { bootSelfhost } from './selfhost';

/**
 * Process entry point: brings the database schema up to date, then boots the
 * app built in ./app.ts onto a real listening socket. Kept separate from
 * app.ts so tests can import the app itself and drive it with app.inject()
 * without ever binding a port.
 */
async function main() {
  try {
    const ran = await migrate();
    if (ran.length > 0) app.log.info({ migrations: ran }, 'Applied database migrations');
  } catch (err) {
    // Two-host mode: a Pi booting while the laptop (primary) is down must still serve reads from its local copy.
    if (!config.readDatabaseUrl) throw err;
    app.log.error({ err }, 'Primary database unreachable at boot; starting read-only, retrying migrations every 60 s');
    const retry = setInterval(() => {
      migrate().then((ran) => {
        clearInterval(retry);
        app.log.info({ migrations: ran }, 'Primary reachable again; migrations checked');
      }, () => {});
    }, 60_000);
    retry.unref();
  }
  // Self-host: local user, install id, schema_ready for the crawler (after migrate, before serving).
  if (SELFHOST) await bootSelfhost(app.log);
  await app.listen({ port: config.port, host: '0.0.0.0' });
  startKeepWarm(app.log, bootWarm);
  startRankScheduler(app.log);
  startRetention(app.log);
  startMeiliSync(app.log);
}

// `docker stop` sends SIGTERM. app.close() stops accepting connections, lets
// in-flight requests finish, then closes the Postgres pool and Redis (see the
// onClose hook in app.ts).
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'Shutting down');
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}

main().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
