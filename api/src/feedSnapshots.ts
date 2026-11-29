import type { FastifyInstance } from 'fastify';
import { pool, readPool } from './db';
import { countryCondition, locationPattern, DIVERSE_MEMBER_ORDER, DIVERSE_PAGE_ORDER, rankedCtes } from './app';
import { cronAuthorized, withRunLock } from './saas/matching';
import { recordCron } from './cronRuns';
import { GROUP_KEY } from './groups';
import { warmCached } from './warm';

/**
 * Feed snapshots. A filtered feed page (GET /v1/jobs without q) used to rank EVERY matching row (DISTINCT ON group, a
 * per-company window, a sort: seconds of CPU for country=IN at 300k jobs) just to hand back 50 of them. For the few
 * low-cardinality keys the web actually uses (country x workplace x age x the default "diverse" order) the first
 * SNAP_DEPTH ranked job ids are stored here, rebuilt by POST /v1/cron/feed-snapshots on the PRIMARY and replicated to the
 * replica like any table. A page is then a primary-key range of 51 rows joined to jobs. Anything else (other cities, q, company, nl,
 * other countries/ages, offset past the depth) or a snapshot older than SNAP_MAX_AGE_MS runs the live query unchanged.
 * Tables: feed_snapshot_meta (one row per key: built_at, n, digest) and feed_snapshot_rows (key, pos, job_id, posted_at), no FK to jobs.
 */
export const SNAP_DEPTH = 2_001; // BROAD_SEARCH_DEPTH (2000) + the probe row that says "has more"
export const SNAP_MAX_AGE_MS = 30 * 60_000;
export const SNAP_DAYS = [0, 1, 7, 30]; // posted_within_days; 0 = any. The web's 24h / week / month.
export const SNAP_WORKPLACES = ['', 'remote', 'hybrid', 'onsite'];
// '' = no country at all. Others fall back to the live query. ponytail: static list; make it data-driven if the mix changes.
const countries = () => ['', ...(process.env.SNAPSHOT_COUNTRIES ?? 'IN,US,GB,DE,CA,SG,AU,NL,FR,AE').split(',').map((c) => c.trim()).filter(Boolean)];

// City feeds (location=Pune): India only, the cities people pick. The key's city is lower case; refresh matches it with the live
// query's own pattern (locationPattern), so a city feed is the same set, ranked once.
const cities = () => (process.env.SNAPSHOT_CITIES ?? 'bengaluru,bangalore,pune,mumbai,hyderabad,chennai,gurugram,delhi,noida,kolkata').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
const CITY_COUNTRY = 'IN';

export const snapKey = (country: string, workplace: string, days: number, city = '') => `${country}|${workplace}|${days}${city ? `|${city}` : ''}`;
export const allSnapKeys = () => [
  ...countries().flatMap((c) => SNAP_WORKPLACES.flatMap((w) => SNAP_DAYS.map((d) => snapKey(c, w, d)))),
  ...cities().flatMap((city) => SNAP_WORKPLACES.flatMap((w) => SNAP_DAYS.map((d) => snapKey(CITY_COUNTRY, w, d, city)))),
];

/** The key a search can be served from, else null. Only the default diverse order, one country at most, no other filter. */
export function snapKeyFor(s: { qTerms: string[]; company?: string; excludeTerms?: string[]; workplaceType?: string; countries: string[]; nlf?: object;
  city?: string; atsProvider?: string; postedWithinDays?: number; includeHidden?: boolean; sort: string; limit: number; offset: number }): string | null {
  if (s.qTerms.length || s.company || s.excludeTerms?.length || s.atsProvider || s.includeHidden || s.sort !== 'diverse') return null;
  if (s.nlf && Object.keys(s.nlf).length) return null;
  if (s.countries.length > 1 || s.offset + s.limit > SNAP_DEPTH - 1) return null;
  const days = s.postedWithinDays ?? 0;
  if (!SNAP_DAYS.includes(days) || !SNAP_WORKPLACES.includes(s.workplaceType ?? '')) return null;
  const city = (s.city ?? '').trim().toLowerCase();
  if (city && (s.countries[0] !== CITY_COUNTRY || !cities().includes(city))) return null;
  return snapKey(s.countries[0] ?? '', s.workplaceType ?? '', days, city);
}

/** key -> built_at (ms), read from the replica and kept 15 s. A missing table (DDL not run yet) or any error: no snapshots, live queries. */
const metaMap = (): Promise<Map<string, number>> => warmCached('feed-snapshot-meta', 15_000, async () => {
  try {
    const { rows } = await readPool.query('SELECT key, built_at FROM feed_snapshot_meta');
    return new Map<string, number>(rows.map((r: any) => [r.key as string, new Date(r.built_at).getTime()]));
  } catch { return new Map<string, number>(); }
});
export const snapshotFresh = async (key: string) => {
  const t = (await metaMap()).get(key);
  return t !== undefined && Date.now() - t < SNAP_MAX_AGE_MS;
};

/** `?` placeholders to $n, for a client query. */
const dollars = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };

/** Rebuilds one key in one transaction (readers see the old list until commit). Returns rows written, or null when the list is unchanged. */
export async function refreshKey(key: string, depth = SNAP_DEPTH): Promise<number | null> {
  const [country, workplace, daysStr, city] = key.split('|');
  const days = Number(daysStr);
  let where = `is_flagged = false AND status = 'active' AND hidden_reason IS NULL`;
  const params: any[] = [];
  if (workplace) { where += ` AND workplace_type = ?`; params.push(workplace); }
  const cc = country ? countryCondition([country]) : null;
  if (cc) { where += ` AND (${cc.sql})`; params.push(...cc.params); }
  if (city) { where += ` AND (location ~* ? OR (workplace_type = 'remote' AND location IS NULL))`; params.push(locationPattern(city)); }
  if (days) { where += ` AND COALESCE(posted_at, created_at) >= NOW() - (INTERVAL '1 day' * ?)`; params.push(days); }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = '120s'`);
    await client.query(`CREATE TEMP TABLE IF NOT EXISTS feed_snapshot_new (pos int, job_id uuid, posted_at timestamptz) ON COMMIT DELETE ROWS`);
    await client.query(dollars(`
      INSERT INTO feed_snapshot_new
      WITH matched AS (
        SELECT id, ${GROUP_KEY()} AS gk, company, COALESCE(posted_at, created_at) AS posted_at, created_at FROM jobs WHERE ${where}
      ), ${rankedCtes(DIVERSE_MEMBER_ORDER)}
      SELECT (ROW_NUMBER() OVER (ORDER BY ${DIVERSE_PAGE_ORDER}) - 1)::int, id, posted_at FROM ranked ORDER BY ${DIVERSE_PAGE_ORDER} LIMIT ${depth}`), params);
    const { rows: [d] } = await client.query(
      `SELECT count(*)::int AS n, md5(coalesce(string_agg(job_id::text, ',' ORDER BY pos), '')) AS digest FROM feed_snapshot_new`);
    const { rows: [old] } = await client.query('SELECT digest FROM feed_snapshot_meta WHERE key = $1', [key]);
    let written: number | null = null;
    if (old?.digest !== d.digest) { // unchanged lists are not rewritten: no WAL for the replica
      await client.query('DELETE FROM feed_snapshot_rows WHERE key = $1', [key]);
      await client.query('INSERT INTO feed_snapshot_rows (key, pos, job_id, posted_at) SELECT $1, pos, job_id, posted_at FROM feed_snapshot_new', [key]);
      written = d.n;
    }
    await client.query(
      `INSERT INTO feed_snapshot_meta (key, built_at, n, digest) VALUES ($1, NOW(), $2, $3)
       ON CONFLICT (key) DO UPDATE SET built_at = NOW(), n = EXCLUDED.n, digest = EXCLUDED.digest`, [key, d.n, d.digest]);
    await client.query('COMMIT');
    return written;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * One cron pass: the keys that are missing or older than `minAgeMs`, stalest first, until `budgetMs` is spent (a key
 * already started is finished, and at least one is done). Only one pass runs at a time (advisory lock); null when another is running.
 */
export const FEED_SNAPSHOT_LOCK = 7_204_064;
export function refreshFeedSnapshots(opts: { budgetMs?: number; minAgeMs?: number; depth?: number } = {}) {
  const { budgetMs = 50_000, minAgeMs = 4 * 60_000, depth = SNAP_DEPTH } = opts;
  return withRunLock(FEED_SNAPSHOT_LOCK, () => recordCron('feed-snapshots', async () => {
    const t0 = Date.now();
    const { rows } = await pool.query('SELECT key, built_at FROM feed_snapshot_meta');
    const built = new Map<string, number>(rows.map((r: any) => [r.key, new Date(r.built_at).getTime()]));
    const due = allSnapKeys().filter((k) => !built.has(k) || t0 - built.get(k)! >= minAgeMs)
      .sort((a, b) => (built.get(a) ?? 0) - (built.get(b) ?? 0));
    let refreshed = 0, rewritten = 0, failed = 0;
    for (const key of due) {
      if (refreshed + failed > 0 && Date.now() - t0 >= budgetMs) break; // always one key, so a pass makes progress
      try { if ((await refreshKey(key, depth)) !== null) rewritten++; refreshed++; } catch { failed++; }
    }
    return { keys: allSnapKeys().length, due: due.length, refreshed, rewritten, failed, remaining: due.length - refreshed - failed, ms: Date.now() - t0 };
  }));
}

export async function feedSnapshotRoutes(app: FastifyInstance) {
  app.post('/v1/cron/feed-snapshots', async (request, reply) => {
    if (!cronAuthorized(request, reply)) return reply;
    const q = (request.query ?? {}) as Record<string, string>;
    const out = await refreshFeedSnapshots({ budgetMs: Number(q.budget_ms) || undefined, minAgeMs: q.min_age_ms !== undefined ? Number(q.min_age_ms) : undefined });
    if (!out) return reply.status(409).send({ error: 'A refresh is already running' });
    return out;
  });
}
