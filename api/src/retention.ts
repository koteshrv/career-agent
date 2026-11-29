import type { FastifyBaseLogger } from 'fastify';
import { pool } from './db';
import { recordCron } from './cronRuns';
import { withRunLock } from './saas/matching';

/**
 * Nightly retention: product_events, error_log and cron_runs older than RETENTION_DAYS (default 90) are deleted, in
 * batches so a long backlog never holds one big lock. The list is fixed on purpose: ai_requests and admin_audit (and
 * every other table) are never pruned here. Runs once a day at 03:xx UTC inside the API (startRetention, production
 * only, started from index.ts) under a Postgres advisory lock, so a second process cannot overlap it.
 */
export const PRUNED_TABLES: readonly { name: string; col: string }[] = [
  { name: 'product_events', col: 'at' },
  { name: 'error_log', col: 'at' },
  { name: 'cron_runs', col: 'started_at' },
];
const BATCH = 10_000, MAX_BATCHES = 100, RETENTION_LOCK = 727280, RUN_HOUR_UTC = 3;

/** RETENTION_DAYS: a whole number of days, 7 or more; anything else is the default 90 (a typo must not wipe the tables). */
export function retentionDays(raw: string | undefined = process.env.RETENTION_DAYS): number {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isInteger(n) && n >= 7 ? n : 90;
}

export const pruneSql = (t: { name: string; col: string }) =>
  `DELETE FROM ${t.name} WHERE id IN (SELECT id FROM ${t.name} WHERE ${t.col} < now() - make_interval(days => $1) LIMIT ${BATCH})`;

/** One pass over the three tables: rows deleted per table. */
export async function pruneOnce(days = retentionDays()): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of PRUNED_TABLES) {
    let total = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const { rowCount } = await pool.query(pruneSql(t), [days]);
      total += rowCount ?? 0;
      if ((rowCount ?? 0) < BATCH) break;
    }
    out[t.name] = total;
  }
  return out;
}

export const runRetention = (log: FastifyBaseLogger | null) =>
  withRunLock(RETENTION_LOCK, () => recordCron('retention', async () => {
    const days = retentionDays();
    const pruned = await pruneOnce(days);
    log?.info({ days, pruned }, 'Retention prune finished');
    return { days, pruned };
  }));

/** Checks every 15 minutes; prunes once per UTC day in the 03:xx hour (a restart in that hour runs it again, harmlessly). */
export function startRetention(log: FastifyBaseLogger): void {
  let lastDay = '';
  const timer = setInterval(() => {
    const now = new Date(), day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() !== RUN_HOUR_UTC || day === lastDay) return;
    lastDay = day;
    runRetention(log).catch((err) => log.warn({ err: (err as Error)?.message }, 'Retention prune failed'));
  }, 15 * 60_000);
  timer.unref();
}

export async function retentionReport() {
  const tables = await Promise.all(PRUNED_TABLES.map(async (t) => {
    const { rows } = await pool.query(`SELECT count(*)::int AS rows, min(${t.col}) AS oldest FROM ${t.name}`).catch(() => ({ rows: [{ rows: 0, oldest: null }] }));
    return { name: t.name, rows: rows[0].rows as number, oldest: rows[0].oldest ? new Date(rows[0].oldest).toISOString() : null };
  }));
  return { days: retentionDays(), tables, docker_log: null };
}
