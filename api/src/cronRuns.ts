import { AsyncLocalStorage } from 'node:async_hooks';
import { pool } from './db';
import { logError } from './errorLog';

/**
 * cron_runs (migration 0085): one row per cron / background run (alerts, digest, match, embed, purge-deleted,
 * rollup-stats, feed-snapshots, status-check), written by recordCron. Read by GET /v1/admin/cron-runs.
 * status: 'ok' | 'error' (the run threw) | 'timeout' (a statement hit the statement timeout, SQLSTATE 57014, whether it
 * aborted the run or a per-user step swallowed it) | 'running'. Per-user failures the run survives are counted in
 * stats.errors and the first is kept in `error`; a timeout among them still makes the run 'timeout'.
 * `setCronStage('stage1')` names the SQL stage that was running, so a timeout says where ("... [stage: alerts.stage1]").
 * Recording never throws and never changes what the run returns.
 */
interface Store { stage: string; errors: number; timeouts: number; first: string | null }
const als = new AsyncLocalStorage<Store>();

export const isTimeout = (err: unknown) => {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === '57014' || /statement timeout/i.test(String(e?.message ?? ''));
};

export function setCronStage(stage: string): void {
  const s = als.getStore();
  if (s) s.stage = stage;
}

/** A failure the run survives (per-user try/catch): counted, and a statement timeout marks the whole run 'timeout'. */
export function noteCronError(err: unknown): void {
  const s = als.getStore();
  if (!s) return;
  s.errors++;
  if (isTimeout(err)) s.timeouts++;
  s.first ??= describe(err, s.stage);
}

/** Tags a rejection with the SQL stage that raised it (race-free where stages run in parallel); the first tag, the innermost, wins. */
export function withStage<T>(stage: string, p: Promise<T>): Promise<T> {
  return p.catch((err) => {
    if (err && typeof err === 'object' && !(err as { cronStage?: string }).cronStage) (err as { cronStage?: string }).cronStage = stage;
    throw err;
  });
}

const describe = (err: unknown, stage: string) => {
  const at = (err as { cronStage?: string } | null)?.cronStage ?? stage;
  return `${(err as Error)?.message ?? String(err)}${at ? ` [stage: ${at}]` : ''}`.slice(0, 500);
};

/** Pure: the row's final status, error text and stats from what the run did. */
export function settle(store: Store, thrown: unknown | undefined, result: unknown, hasThrown: boolean) {
  const timeout = store.timeouts > 0 || (hasThrown && isTimeout(thrown));
  const status = timeout ? 'timeout' : hasThrown ? 'error' : 'ok';
  const error = hasThrown ? describe(thrown, store.stage) : store.first;
  const base = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : result === null || result === undefined ? {} : { result };
  const stats = { ...base, ...(store.errors ? { errors: store.errors, timeouts: store.timeouts } : {}), ...(store.stage ? { stage: store.stage } : {}) };
  return { status, error, stats };
}

export async function recordCron<T>(job: string, run: () => Promise<T>): Promise<T> {
  const store: Store = { stage: '', errors: 0, timeouts: 0, first: null };
  const started = Date.now();
  const id = await pool.query<{ id: string }>(`INSERT INTO cron_runs (job, status) VALUES ($1, 'running') RETURNING id`, [job])
    .then((r) => r.rows[0]?.id, () => undefined);
  let result: T | undefined, thrown: unknown, hasThrown = false;
  try {
    result = await als.run(store, run);
    return result;
  } catch (err) {
    thrown = err; hasThrown = true;
    throw err;
  } finally {
    const f = settle(store, thrown, result, hasThrown);
    if (id) {
      await pool.query(
        `UPDATE cron_runs SET finished_at = now(), status = $2, duration_ms = $3, error = $4, stats = $5::jsonb WHERE id = $1`,
        [id, f.status, Date.now() - started, f.error, JSON.stringify(f.stats)]
      ).catch(() => {});
    }
    if (f.status !== 'ok') logError({ source: 'cron', route: `cron:${job}`, method: 'CRON', status: null, message: `${job}: ${f.status}: ${f.error ?? ''}`, stack: hasThrown ? (thrown as Error)?.stack : undefined });
  }
}
