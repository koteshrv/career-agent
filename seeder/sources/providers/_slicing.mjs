// @ts-check
// Completeness accounting and cap-beating facet slicing for listing providers.
//
// report(jobs, {...}) tags a provider's result with what the source said it
// holds. bridge.mjs reads the tags and prints {jobs, total_reported, truncated,
// slices}; the runner stores them per run (crawl_runs) and warns below 95%.
// The tags are non-enumerable, so a test's deepEqual on the array ignores them.
//
// sliceCrawl() beats a search API's result cap (Workday ~2,000 per query, Oracle
// HCM and Feishu/ByteDance 10,000 offsets, ...): when a query reports total >=
// cap it is split by a facet (country, location, category, ...) the source
// offers, recursively, until every slice is under the cap; slices are merged
// and deduped by job URL. Caps and facet preferences per provider: config/slicing.json.
import { readConfig } from '../config.mjs';

/**
 * @typedef {{ id: string, count?: number }} FacetValue
 * @typedef {{ dim: string, values: FacetValue[], exclusive?: boolean }} Facet
 *   exclusive: false when a job can carry several values (multi-location), so
 *   the children's counts may not be summed into an estimate of the total.
 * @typedef {{ total: number|null, facets?: Facet[], [k: string]: any }} Probe
 */

/**
 * Slicing settings for one provider from config/slicing.json ({cap, order, partial}).
 * @param {string} provider @returns {{ cap?: number, order?: string[], partial?: boolean }}
 */
export function slicingConfig(provider) {
  const c = readConfig('slicing.json')[provider];
  if (!c) throw new Error(`config/slicing.json: no entry for "${provider}"`);
  return c;
}

/**
 * @template {any[]} T
 * @param {T} jobs
 * @param {{ total?: number|null, truncated?: boolean, slices?: number }} meta
 * @returns {T}
 */
export function report(jobs, { total = null, truncated = false, slices } = {}) {
  const def = (k, value) => Object.defineProperty(jobs, k, { value, configurable: true, writable: true, enumerable: false });
  def('total_reported', typeof total === 'number' && Number.isFinite(total) ? total : null);
  def('truncated', Boolean(truncated));
  if (slices != null) def('slices', slices);
  return jobs;
}

/**
 * The facet to split a too-large slice on, or null. A facet whose counts cover
 * the slice's total (>= 99%) is preferred, cheapest first (one probe per value,
 * plus a penalty per value that is itself over the cap), then by `order`.
 * Facets with unknown counts are assumed to cover. A facet that covers less is
 * used only when it still reaches more than the cap would, and only when
 * `partial` is on (a provider whose leaf pull reaches past the cap turns it off).
 *
 * @param {Facet[]} facets @param {Record<string, string>} filters
 * @param {number} total @param {number} cap @param {string[]} order
 * @returns {Facet|null}
 */
export function pickFacet(facets, filters, total, cap, order = [], partial = true) {
  const rank = (/** @type {Facet} */ f) => { const i = order.indexOf(f.dim); return i === -1 ? order.length : i; };
  const scored = [];
  for (const f of facets || []) {
    if (!f || !f.dim || f.dim in filters || !Array.isArray(f.values)) continue;
    const values = f.values.filter((v) => v && v.id != null && v.count !== 0);
    if (values.length < 2) continue;
    const known = values.every((v) => typeof v.count === 'number');
    const covered = known ? values.reduce((s, v) => s + /** @type {number} */ (v.count), 0) : Infinity;
    const over = known ? values.filter((v) => /** @type {number} */ (v.count) >= cap).length : 0;
    scored.push({ f: { ...f, values }, covers: covered >= total * 0.99, covered: Math.min(covered, total), cost: values.length + over * 50 });
  }
  const full = scored.filter((s) => s.covers).sort((a, b) => a.cost - b.cost || rank(a.f) - rank(b.f));
  if (full.length) return full[0].f;
  if (!partial) return null;
  const best = scored.sort((a, b) => b.covered - a.covered)[0];
  return best && best.covered > cap ? best.f : null;
}

/**
 * Crawl a board completely by recursive facet slicing.
 *
 * probe(filters) fetches the first page of one slice ({dim: valueId, ...};
 * {} is the whole board) and returns its total and the facets it offers.
 * fetchAll(filters, probed) pulls that slice completely (reusing the probe's
 * first page); a report()-tagged result with truncated: true marks the crawl
 * truncated. A slice still >= cap with nothing left to split on is pulled as
 * far as the source allows and marks the crawl truncated. A failing slice
 * (probe or pull) is logged and marks the crawl truncated; only a failure of
 * the root query propagates.
 *
 * total_reported is the root's total, or, when the root itself is capped, the
 * sum of the children's totals over an exclusive facet (the larger of the two).
 *
 * @param {{
 *   probe: (filters: Record<string, string>) => Promise<Probe>,
 *   fetchAll: (filters: Record<string, string>, probed: Probe) => Promise<any[]>,
 *   cap: number,
 *   order?: string[],
 *   key?: (job: any) => string,
 *   maxProbes?: number,
 *   log?: (msg: string) => void,
 *   name?: string,
 *   partial?: boolean,
 * }} opts
 */
export async function sliceCrawl({ probe, fetchAll, cap, order = [], key = (j) => j.url, maxProbes = 400, log = console.error, name = '', partial = true }) {
  /** @type {Map<string, any>} */
  const byKey = new Map();
  let probes = 0;
  let leaves = 0;
  let truncated = false;

  /** @returns {Promise<number>} the slice's best-known size */
  async function crawl(/** @type {Record<string, string>} */ filters) {
    probes++;
    const p = await probe(filters);
    const total = typeof p.total === 'number' ? p.total : null;
    const facet = total !== null && total >= cap && probes < maxProbes
      ? pickFacet(p.facets || [], filters, total, cap, order, partial)
      : null;
    if (!facet) {
      leaves++;
      const jobs = await fetchAll(filters, p);
      for (const j of jobs) { const k = key(j); if (k && !byKey.has(k)) byKey.set(k, j); }
      const leafTruncated = /** @type {any} */ (jobs).truncated;
      if (leafTruncated || (leafTruncated === undefined && total !== null && total >= cap)) {
        truncated = true;
        if (total !== null && total >= cap) log(`⚠️  ${name}: slice ${JSON.stringify(filters)} still reports ${total} (cap ${cap}) with no facet left to split on`);
      }
      return total ?? jobs.length;
    }
    let sum = 0;
    let max = 0;
    for (const v of facet.values) {
      const child = { ...filters, [facet.dim]: String(v.id) };
      let n = typeof v.count === 'number' ? v.count : 0;
      try {
        n = await crawl(child);
      } catch (err) {
        // One failed slice must not throw away the others: keep going, flagged.
        truncated = true;
        log(`⚠️  ${name}: slice ${JSON.stringify(child)} failed (${/** @type {any} */ (err)?.message}) — kept the rest`);
      }
      sum += n;
      max = Math.max(max, n);
    }
    return Math.max(total ?? 0, facet.exclusive === false ? max : sum);
  }

  const root = await crawl({});
  const jobs = [...byKey.values()];
  // A non-exclusive split only knows its largest child, so never report fewer than were found.
  const reported = Math.max(root, jobs.length);
  if (leaves > 1) log(`${name}: ${leaves} slices (${probes} probes) -> ${jobs.length} unique of ~${reported} reported`);
  return report(jobs, { total: reported, truncated, slices: leaves });
}
