import type { FastifyBaseLogger } from 'fastify';
import { pool } from '../db';
import { redis } from '../redis';
import { recordCron } from '../cronRuns';
import { withRunLock } from '../saas/matching';
import { getMeiliClient, type MeiliClient } from './client';
import { isMeiliEnabled } from './config';
import { meiliSynonyms } from '../search/synonyms';
import { diffMeiliSettings } from './drift';
import { DESC_CHARS, isVisibleJob, jobToMeiliDoc, type MeiliJobDoc } from './mapper';
import { INDIA_PLACE_SQL_RE } from '../app';

export const MEILI_SEARCHABLE_ATTRIBUTES = ['title', 'skills', 'company', 'desc'];
export const MEILI_FILTERABLE_ATTRIBUTES = [
  'country',
  'location',
  'company',
  'company_key',
  'cities',
  'workplace_type',
  'employment_type',
  'seniority',
  'job_category',
  'yoe_min',
  'yoe_max',
  'skills',
  'posted',
  'sector',
];
export const MEILI_SORTABLE_ATTRIBUTES = ['posted'];
export const MEILI_MAX_TOTAL_HITS = 5000;

export const OVERLAP_MS = 5000;
export const BATCH_SIZE = Number(process.env.MEILI_SYNC_BATCH) || 500; // raise to ~2000 for a full backfill

/** The index holds India's jobs only (ingest is India-only; other countries search Postgres). A null country counts when its place text is Indian, as countryCondition does. */
export const IN_SCOPE_SQL = (re: string) => `(j.country_code = 'IN' OR (j.country_code IS NULL AND j.location ~* ${re}))`;
const DESC_SQL = `LEFT(REGEXP_REPLACE(LEFT(COALESCE(j.cleaned_description, j.raw_description, ''), ${DESC_CHARS * 2}), '\\s+', ' ', 'g'), ${DESC_CHARS})`;
export const MAX_ENQUEUED_TASKS = 2;
export const MEILI_SYNC_LOCK = 727282;
export const MEILI_RECONCILE_LOCK = 727283;
export const RECONCILE_HOUR_UTC = 4;

export const REDIS_CURSOR_KEY = 'meili:sync:cursor';
export const REDIS_CURSOR_ID_KEY = 'meili:sync:cursor_id';
export const DB_CURSOR_SETTING_KEY = 'meili_sync_cursor';

export interface MeiliSyncStatus {
  enabled: boolean;
  url: string;
  index: string;
  last_sync_at: string | null;
  cursor: string | null;
  lag_seconds: number | null;
  doc_count: number | null;
  is_indexing: boolean | null;
  last_error: string | null;
}

let syncStatus: MeiliSyncStatus = {
  enabled: false,
  url: '',
  index: '',
  last_sync_at: null,
  cursor: null,
  lag_seconds: null,
  doc_count: null,
  is_indexing: null,
  last_error: null,
};

export function getMeiliSyncStatus(): MeiliSyncStatus {
  return { ...syncStatus, enabled: isMeiliEnabled() };
}

/** Facet values: most frequent first, and room for the largest vocabulary (skills is cut to the top few in the route). */
export const MEILI_MAX_VALUES_PER_FACET = 200;

/** Every setting we own, as sent to Meilisearch. The drift check (diffMeiliSettings) compares the live index against this. */
export function desiredMeiliSettings(): Record<string, unknown> {
  return {
    searchableAttributes: MEILI_SEARCHABLE_ATTRIBUTES,
    filterableAttributes: MEILI_FILTERABLE_ATTRIBUTES,
    sortableAttributes: MEILI_SORTABLE_ATTRIBUTES,
    pagination: {
      maxTotalHits: MEILI_MAX_TOTAL_HITS,
    },
    faceting: { maxValuesPerFacet: MEILI_MAX_VALUES_PER_FACET, sortFacetValuesBy: { '*': 'count' } },
    // Smaller, cheaper index with the same results for ordinary queries: word proximity per attribute, typos only on longer
    // words and never on skills, newest first among equally good matches, and a hard stop on slow searches.
    proximityPrecision: 'byAttribute',
    typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 6, twoTypos: 10 }, disableOnAttributes: ['skills'] },
    // exactness before attribute: an exact token in the company (CRED) beats a prefix of a title word (credit).
    rankingRules: ['words', 'typo', 'proximity', 'exactness', 'attribute', 'sort', 'posted:desc'],
    // Same alias groups the Postgres search expands (src/search/synonyms.ts); Meilisearch wants term -> others.
    synonyms: meiliSynonyms(),
    searchCutoffMs: 1500,
  };
}

/** Sends the settings only when the live index differs (so a restart enqueues nothing, and a settings change never rewrites what it need not). */
export async function applyMeiliSettings(
  client: MeiliClient,
  log?: FastifyBaseLogger | null
): Promise<void> {
  await client.createIndexIfNotExists(client.index, 'id');
  const desired = desiredMeiliSettings();
  const drift = await client.getSettings(client.index).then((live) => diffMeiliSettings(live, desired)).catch(() => null);
  if (drift && drift.length === 0) {
    log?.info({ index: client.index }, 'Meilisearch settings already match');
    return;
  }
  await client.updateSettings(client.index, desired);
  log?.info({ index: client.index, changed: drift?.map((d) => d.setting) }, 'Meilisearch settings applied idempotently');
}

/** The cursor as stored: an ISO string (microseconds when it came from a row) and the id of the last row copied, if known. */
export async function getSyncPosition(redisClient = redis, db = pool): Promise<{ ts: string; id: string | null } | null> {
  try {
    const raw = await redisClient.get(REDIS_CURSOR_KEY);
    if (raw && !Number.isNaN(Date.parse(raw))) {
      const id = await redisClient.get(REDIS_CURSOR_ID_KEY).catch(() => null);
      return { ts: raw, id: id || null };
    }
  } catch {}
  try {
    const { rows } = await db.query(
      'SELECT value->>\'cursor\' AS cursor, value->>\'id\' AS id FROM app_settings WHERE key = $1',
      [DB_CURSOR_SETTING_KEY]
    );
    const c = rows[0]?.cursor;
    if (c && !Number.isNaN(Date.parse(c))) return { ts: c, id: rows[0]?.id || null };
  } catch {}
  return null;
}

export async function getSyncCursor(
  client?: MeiliClient,
  db = pool,
  redisClient = redis
): Promise<Date> {
  const pos = await getSyncPosition(redisClient, db);
  if (pos) return new Date(pos.ts);

  // Fallback / initial setup:
  // If Meili already has documents, cursor defaults to current time so it doesn't reindex 1M+ docs.
  if (client) {
    try {
      const stats = await client.getStats(client.index);
      if (stats.numberOfDocuments > 0) {
        const now = new Date();
        await saveSyncCursor(now, db, redisClient);
        return now;
      }
    } catch {}
  }

  // Brand new index: start from epoch 0
  return new Date(0);
}

export async function saveSyncCursor(
  cursor: Date | string,
  db = pool,
  redisClient = redis,
  id: string | null = null
): Promise<void> {
  const iso = typeof cursor === 'string' ? cursor : cursor.toISOString();
  try {
    await redisClient.set(REDIS_CURSOR_KEY, iso);
    await redisClient.set(REDIS_CURSOR_ID_KEY, id ?? '');
  } catch {}

  try {
    await db.query(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ($1, jsonb_build_object('cursor', $2::text, 'id', $3::text), now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [DB_CURSOR_SETTING_KEY, iso, id]
    );
  } catch {}
}

export async function waitForMeiliBackpressure(
  client: MeiliClient,
  maxEnqueued = MAX_ENQUEUED_TASKS,
  maxWaitMs = 30_000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const count = await client.getEnqueuedTaskCount().catch(() => 0);
    if (count <= maxEnqueued) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false; // still backed up: the caller decides (the incremental sync skips this run instead of piling on more tasks)
}

/** The sync batch reads big descriptions from disk; on a busy small server that outruns the pool's 10 s limit meant for user requests. */
async function queryUpTo(db: typeof pool, sql: string, params: unknown[], ms: number) {
  if (typeof (db as any).connect !== 'function') return db.query(sql, params as any[]);
  const c = await db.connect();
  try {
    await c.query(`BEGIN; SET LOCAL statement_timeout = ${ms}`);
    const res = await c.query(sql, params as any[]);
    await c.query('COMMIT');
    return res;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function syncIncremental(
  client: MeiliClient,
  log?: FastifyBaseLogger | null,
  deps: { db?: typeof pool; redisClient?: typeof redis; batchSize?: number } = {}
): Promise<{ upserted: number; deleted: number; lag_seconds: number; cursor: string; meili_docs?: number }> {
  const db = deps.db ?? pool;
  const redisClient = deps.redisClient ?? redis;
  const batchSize = deps.batchSize ?? BATCH_SIZE;

  const cursor = await getSyncCursor(client, db, redisClient);
  // Page by (updated_at, id) at microsecond precision: bulk updates stamp 1,000+ rows with one timestamp, and a
  // timestamp-only cursor re-read the same batch forever.
  const pos = await getSyncPosition(redisClient, db);
  const sinceTs = pos?.ts ?? cursor.toISOString();
  const sinceId = pos?.id ?? null;

  if (!(await waitForMeiliBackpressure(client))) {
    log?.warn('Meilisearch queue is backed up; skipping this incremental sync run');
    return { upserted: 0, deleted: 0, lag_seconds: Math.max(0, Math.round((Date.now() - new Date(sinceTs).getTime()) / 1000)), cursor: new Date(sinceTs).toISOString() };
  }

  const { rows } = await queryUpTo(db, `
    SELECT j.id, j.title, j.company, j.location, CASE WHEN j.country_code IS NULL AND ${IN_SCOPE_SQL('$4')} THEN 'IN' ELSE j.country_code END AS country_code, j.workplace_type, j.employment_type,
           j.seniority, j.job_category, j.yoe_min, j.yoe_max, j.skills, j.cities, j.status, j.is_flagged,
           j.hidden_reason, j.updated_at, ${IN_SCOPE_SQL('$4')} AS in_scope,
           to_char(j.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
           EXTRACT(EPOCH FROM COALESCE(j.posted_at, j.created_at))::bigint AS posted,
           CASE WHEN j.status = 'active' AND NOT j.is_flagged AND j.hidden_reason IS NULL AND ${IN_SCOPE_SQL('$4')}
                THEN ${DESC_SQL}
                ELSE '' END AS "desc"
    FROM jobs j
    WHERE j.updated_at >= $1::timestamptz AND (j.updated_at > $1::timestamptz OR j.id > $3)
      AND (j.country_code IS NULL OR j.country_code = 'IN' OR j.status <> 'active')
    ORDER BY j.updated_at ASC, j.id ASC
    LIMIT $2
  `, [sinceTs, batchSize, sinceId, INDIA_PLACE_SQL_RE], 90_000);

  let upserted = 0;
  let deleted = 0;
  let nextCursor: Date | string = cursor;
  let nextId: string | null = sinceId;

  if (rows.length > 0) {
    const toUpsertDocs: MeiliJobDoc[] = [];
    const toDeleteIds: string[] = [];

    for (const r of rows) {
      if (isVisibleJob(r) && r.in_scope) {
        toUpsertDocs.push(jobToMeiliDoc(r));
      } else {
        toDeleteIds.push(String(r.id));
      }
    }

    if (toUpsertDocs.length > 0) {
      await waitForMeiliBackpressure(client);
      await client.addDocuments(client.index, toUpsertDocs, 'id');
      upserted += toUpsertDocs.length;
    }

    if (toDeleteIds.length > 0) {
      await waitForMeiliBackpressure(client);
      await client.deleteDocuments(client.index, toDeleteIds);
      deleted += toDeleteIds.length;
    }

    const lastRow = rows[rows.length - 1];
    nextCursor = lastRow.cursor_ts ?? new Date(lastRow.updated_at).toISOString();
    nextId = String(lastRow.id);
  } else {
    // If no rows were modified, advance cursor to now minus overlap
    nextCursor = new Date(Date.now() - OVERLAP_MS);
    nextId = null;
  }

  await saveSyncCursor(nextCursor, db, redisClient, nextId);
  const cursorDate = new Date(nextCursor);
  const lagSeconds = Math.max(0, Math.round((Date.now() - cursorDate.getTime()) / 1000));

  let docCount: number | null = null;
  let isIndexing: boolean | null = null;
  try {
    const stats = await client.getStats(client.index);
    docCount = stats.numberOfDocuments;
    isIndexing = stats.isIndexing;
  } catch {}

  syncStatus = {
    enabled: true,
    url: client.url,
    index: client.index,
    last_sync_at: new Date().toISOString(),
    cursor: cursorDate.toISOString(),
    lag_seconds: lagSeconds,
    doc_count: docCount,
    is_indexing: isIndexing,
    last_error: null,
  };

  log?.info({ upserted, deleted, lagSeconds, cursor: cursorDate.toISOString(), docCount }, 'Meilisearch incremental sync completed');
  return {
    upserted,
    deleted,
    lag_seconds: lagSeconds,
    cursor: cursorDate.toISOString(),
    meili_docs: docCount ?? undefined,
  };
}

export async function reconcileMeili(
  client: MeiliClient,
  log?: FastifyBaseLogger | null,
  db = pool
): Promise<{ db_docs: number; meili_docs: number; drift: number; repaired: number; removed: number }> {
  const { rows: dbCountRow } = await db.query(`
    SELECT count(*)::int AS count
    FROM jobs j
    WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${IN_SCOPE_SQL('$1')}
  `, [INDIA_PLACE_SQL_RE]);
  const dbDocs = Number(dbCountRow[0]?.count ?? 0);
  const stats = await client.getStats(client.index);
  const meiliDocs = stats.numberOfDocuments;
  const drift = Math.abs(dbDocs - meiliDocs);

  let repaired = 0;
  if (drift > 0) {
    log?.warn({ dbDocs, meiliDocs, drift }, 'Meilisearch drift detected during nightly reconcile, repairing...');
    // Repair: select recently updated visible jobs and upsert them
    const { rows: missing } = await db.query(`
      SELECT j.id, j.title, j.company, j.location, CASE WHEN j.country_code IS NULL THEN 'IN' ELSE j.country_code END AS country_code, j.workplace_type, j.employment_type,
             j.seniority, j.job_category, j.yoe_min, j.yoe_max, j.skills, j.cities, j.status, j.is_flagged,
             j.hidden_reason, j.updated_at,
             EXTRACT(EPOCH FROM COALESCE(j.posted_at, j.created_at))::bigint AS posted,
             ${DESC_SQL} AS "desc"
      FROM jobs j
      WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${IN_SCOPE_SQL('$1')}
      ORDER BY j.updated_at DESC
      LIMIT 2000
    `, [INDIA_PLACE_SQL_RE]);
    if (missing.length > 0) {
      await waitForMeiliBackpressure(client);
      await client.addDocuments(client.index, missing.map(jobToMeiliDoc), 'id');
      repaired += missing.length;
    }
  }

  const removed = await removeStaleMeiliDocs(client, log, db);

  log?.info({ dbDocs, meiliDocs, drift, repaired, removed }, 'Meilisearch nightly reconcile completed');
  return { db_docs: dbDocs, meili_docs: meiliDocs, drift, repaired, removed };
}

/** Run syncIncremental back to back while batches come back full, so a backlog drains instead of crawling at one batch a minute. */
export async function drainIncremental(
  client: MeiliClient,
  log?: FastifyBaseLogger | null,
  budgetMs = 10 * 60_000,
  run: typeof syncIncremental = syncIncremental
) {
  const start = Date.now();
  let res = await run(client, log);
  while (res.upserted + res.deleted >= BATCH_SIZE && Date.now() - start < budgetMs) {
    res = await run(client, log);
  }
  return res;
}

export function startMeiliSync(log: FastifyBaseLogger): void {
  if (!isMeiliEnabled()) {
    log.info('Meilisearch sync scheduler disabled (MEILI_URL unset)');
    return;
  }
  const client = getMeiliClient();

  // Apply settings at startup idempotently
  applyMeiliSettings(client, log).catch((err) => {
    log.error({ err: (err as Error)?.message }, 'Failed to apply Meilisearch settings at startup');
  });

  // 1-minute incremental sync
  const syncTimer = setInterval(() => {
    withRunLock(MEILI_SYNC_LOCK, () =>
      recordCron('meili-sync', async () => {
        try {
          return await drainIncremental(client, log);
        } catch (err: any) {
          syncStatus.last_error = err?.message || String(err);
          throw err;
        }
      })
    ).catch((err) => log.warn({ err: (err as Error)?.message }, 'Meilisearch sync run failed'));
  }, 60_000);
  syncTimer.unref();

  // Nightly reconcile
  let lastReconcileDay = '';
  const reconcileTimer = setInterval(() => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() !== RECONCILE_HOUR_UTC || day === lastReconcileDay) return;
    lastReconcileDay = day;
    withRunLock(MEILI_RECONCILE_LOCK, () =>
      recordCron('meili-reconcile', async () => {
        try {
          return await reconcileMeili(client, log);
        } catch (err: any) {
          syncStatus.last_error = err?.message || String(err);
          throw err;
        }
      })
    ).catch((err) => log.warn({ err: (err as Error)?.message }, 'Meilisearch reconcile failed'));
  }, 15 * 60_000);
  reconcileTimer.unref();
}

/** Delete index docs whose job is gone or no longer visible in Postgres. */
export async function removeStaleMeiliDocs(
  client: MeiliClient,
  log?: FastifyBaseLogger | null,
  db = pool,
  pageSize = 5000
): Promise<number> {
  let removed = 0;
  for (let offset = 0; ; offset += pageSize) {
    const ids = await client.listDocumentIds(client.index, offset, pageSize);
    if (ids.length === 0) break;
    const { rows } = await db.query(
      `SELECT j.id::text AS id FROM jobs j
       WHERE j.id::text = ANY($1) AND j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${IN_SCOPE_SQL('$2')}`,
      [ids, INDIA_PLACE_SQL_RE]
    );
    const live = new Set(rows.map((r: { id: string }) => r.id));
    const stale = ids.filter((id) => !live.has(id));
    if (stale.length) {
      if (!(await waitForMeiliBackpressure(client))) {
        log?.warn('Meilisearch queue is backed up; stopping stale cleanup, next reconcile resumes it');
        break;
      }
      await client.deleteDocuments(client.index, stale);
      removed += stale.length;
    }
    if (ids.length < pageSize) break;
  }
  if (removed) log?.warn({ removed }, 'Meilisearch reconcile removed stale docs');
  return removed;
}
