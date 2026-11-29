import type { Pool } from "pg";
import { readPool } from "./db";
import { displayCompany } from "./companyName";
import { listingSignals, type ListingSignal } from "./saas/listing-signals";

/**
 * The seeder's flags and aggregator credit (migration 0035's generated columns) on every job object the web shows.
 * company_type has no data yet: always null, so clients can read the key.
 */
export const JOB_FLAG_COLUMNS = (alias = "") =>
  `${alias}source, ${alias}source_url, ${alias}apply_process, ${alias}hidden_reason, NULL::text AS company_type`;

/** Job groups (migration 0032): a posting without group_id is a group of one, keyed by its own id. */
export const GROUP_KEY = (alias = "") => `COALESCE(${alias}group_id, ${alias}id::text)`;

export const MAX_GROUP_LOCATIONS = 5;
export const MAX_GROUP_MEMBERS = 200;

/** What the user asked for, to list matching locations first: a city regex (locationPattern) and/or country codes. */
export interface LocationPref {
  locRe?: string | null;
  countries?: string[] | null;
}

/**
 * Adds group_size (active members), group_places (their distinct locations) and group_locations (up to 5 distinct member locations, ones matching `pref`
 * first, then the most postings) to rows carrying group_id. One query over the member index for the groups on the page.
 * `group_id` is removed from the rows; a row without one gets group_size 1 and its own location.
 */
export async function withGroupInfo<
  T extends { group_id?: string | null; location?: string | null }
>(
  rows: T[],
  pref: LocationPref = {},
  db: Pool = readPool
): Promise<
  (Omit<T, "group_id"> & {
    group_size: number;
    group_places: number;
    group_locations: string[];
    signals?: ListingSignal[];
  })[]
> {
  const ids = [...new Set(rows.map((r) => r.group_id).filter((g): g is string => !!g))];
  const info = new Map<string, { n: number; places: number; locs: string[] }>();
  if (ids.length) {
    const { rows: g } = await db.query(
      `SELECT k.gid, m.n, m.locs
       FROM unnest($1::text[]) k(gid)
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS n, count(DISTINCT location)::int AS places,
                (SELECT array_agg(l.location ORDER BY l.hit DESC, l.c DESC, l.location)
                   FROM (SELECT location, bool_or(hit) AS hit, count(*) AS c
                           FROM (SELECT location,
                                        (($2::text IS NOT NULL AND location ~* $2) OR ($3::text[] IS NOT NULL AND country_code = ANY($3))) AS hit
                                   FROM jobs WHERE group_id = k.gid AND status = 'active' AND is_flagged = false) x
                          WHERE location IS NOT NULL GROUP BY location
                          ORDER BY bool_or(hit) DESC, count(*) DESC, location LIMIT ${MAX_GROUP_LOCATIONS}) l) AS locs
           FROM jobs WHERE group_id = k.gid AND status = 'active' AND is_flagged = false) m`,
      [ids, pref.locRe ?? null, pref.countries?.length ? pref.countries : null]
    );
    for (const r of g) info.set(r.gid, { n: r.n, places: r.places, locs: r.locs ?? [] });
  }
  return rows.map(({ group_id, ...r }) => {
    const i = group_id ? info.get(group_id) : undefined;
    const signals = (r as any).signals ?? listingSignals(r);
    const base = {
      ...r,
      ...(typeof (r as any).company === "string" ? { company: displayCompany((r as any).company) } : {}),
      group_size: i ? Math.max(i.n, 1) : 1,
      group_places: i ? Math.max(i.places, 1) : 1,
      group_locations: i ? i.locs : r.location ? [r.location] : [],
      ...(signals.length > 0 ? { signals } : {}),
    };
    return base as any;
  });
}
