import type { FastifyInstance } from 'fastify';
import { readPool } from './db';
import { CITY_LOOKUP } from './search/nlquery';
import { timed } from './timing';
import { warmCached } from './warm';

/**
 * GET /v1/cities?country=XX: the cities with the most active jobs in a country, for the city filter.
 * One aggregate over every country (a second or two, in the background: warmCached serves the old list while it refreshes and keeps
 * it warm), shared by every request. Nothing heavy runs at request time.
 */
const CITIES_CACHE_MS = 6 * 3600_000;
const TOP = 100;
/** A region, not a city: the enrichment sometimes puts the state in `cities`. */
const NOT_A_CITY = new Set([
  'remote', 'hybrid', 'onsite', 'anywhere', 'worldwide', 'india', 'usa', 'uk', 'united states', 'united kingdom',
  'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat', 'haryana', 'himachal pradesh', 'jharkhand', 'karnataka',
  'kerala', 'madhya pradesh', 'maharashtra', 'odisha', 'punjab', 'rajasthan', 'tamil nadu', 'telangana', 'uttar pradesh', 'uttarakhand', 'west bengal',
]);

export interface CityRow { cc: string; city: string; n: number }
export interface CityCount { city: string; jobs: number }

/**
 * Per-country top cities from (country, city, jobs) rows. A city belongs to ONE country: where most of its jobs say it is (a posting
 * whose country_code was set wrongly, "Sydney" under GB, is then not listed in the UK). Spellings are merged ("Bangalore" is "Bengaluru",
 * the name the city filter takes) and regions are dropped. Pure.
 */
export function cityIndex(rows: CityRow[]): Map<string, CityCount[]> {
  const per = new Map<string, Map<string, number>>(); // city key -> country -> jobs
  const shown = new Map<string, string>();            // city key -> display name
  for (const { cc, city, n } of rows) {
    const raw = city.trim().replace(/\s+/g, ' ');
    const key = raw.toLowerCase();
    if (!raw || NOT_A_CITY.has(key)) continue;
    const name = CITY_LOOKUP.get(key) ?? raw;
    const k = name.toLowerCase();
    shown.set(k, name);
    const m = per.get(k) ?? new Map<string, number>();
    const code = cc.toUpperCase();
    m.set(code, (m.get(code) ?? 0) + n);
    per.set(k, m);
  }
  const out = new Map<string, CityCount[]>();
  for (const [k, m] of per) {
    const [home, jobs] = [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    out.set(home, [...(out.get(home) ?? []), { city: shown.get(k)!, jobs }]);
  }
  for (const [cc, list] of out) out.set(cc, list.sort((a, b) => b.jobs - a.jobs || a.city.localeCompare(b.city)).slice(0, TOP));
  return out;
}

/** A background aggregate on the read replica with its own statement timeout: scanning every job's cities takes 5 to 10 s on a busy small server, past the pool's 10 s. */
async function aggregate<T>(sql: string): Promise<T[]> {
  const client = await readPool.connect();
  try {
    await client.query(`BEGIN READ ONLY; SET LOCAL statement_timeout = '120s'`);
    const { rows } = await client.query(sql);
    await client.query('COMMIT');
    return rows as T[];
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const loadCities = () => warmCached('cities', CITIES_CACHE_MS, () => timed('cities_db', async () => cityIndex((await aggregate<CityRow>(`
  SELECT country_code AS cc, c AS city, COUNT(*)::int AS n
  FROM jobs, unnest(cities) c
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL AND country_code IS NOT NULL AND cities IS NOT NULL
  GROUP BY country_code, c HAVING COUNT(*) >= 2`)))), true);

// Jobs with no city at all, per country: the menu's "No city listed" row.
const loadNoCity = () => warmCached('cities_none', CITIES_CACHE_MS, async () => new Map((await aggregate<{ cc: string; n: number }>(`
  SELECT country_code AS cc, COUNT(*)::int AS n FROM jobs
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL AND country_code IS NOT NULL AND cities IS NULL
  GROUP BY country_code`)).map((r) => [r.cc, r.n] as const)), true);

export async function citiesRoutes(app: FastifyInstance) {
  app.get('/v1/cities', async (request, reply) => {
    const cc = String((request.query as any)?.country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return reply.status(400).send({ error: 'country is required (a two-letter code, e.g. IN)' });
    const cities = (await loadCities()).get(cc) ?? [];
    const none = (await loadNoCity()).get(cc) ?? 0;
    if (none >= 50) cities.push({ city: 'No city listed', jobs: none });
    return reply.header('Cache-Control', 'public, max-age=3600, s-maxage=3600').send({ success: true, country: cc, cities, unspecified: none });
  });
}
