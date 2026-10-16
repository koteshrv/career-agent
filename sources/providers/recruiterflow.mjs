// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Recruiterflow provider — the careers page at
// `https://recruiterflow.com/<tenant>/jobs` inlines every opening as
// `window.jobsList = {...};` (no pagination, no auth). One module for all
// tenants: the tenant is the first path segment of `careers_url` on
// recruiterflow.com, or `recruiterflow: { tenant }` with an explicit
// `provider: recruiterflow` for a company that only links to the board.
//
// jobsList groups the same jobs by department, group and location, so rows are
// deduped by job_id. The list carries no description (it needs a per-job page).

import { fetchTextWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ORIGIN = 'https://recruiterflow.com';
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Tenant slug from `recruiterflow.tenant` or a recruiterflow.com URL; null when neither is usable. */
export function resolveTenant(entry) {
  const explicit = entry?.recruiterflow?.tenant;
  if (typeof explicit === 'string' && TENANT_RE.test(explicit)) return explicit;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.hostname !== 'recruiterflow.com') return null;
    const seg = u.pathname.split('/').filter(Boolean)[0] || '';
    return TENANT_RE.test(seg) ? seg : null;
  } catch {
    return null;
  }
}

// "2026-04-08T07:05:07+0000" — the offset has no colon, which not every engine parses.
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Parse the careers page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @param {string} tenant
 * @returns {import('./_types.js').Job[]}
 */
export function parseRecruiterflowPage(html, company, tenant) {
  const page = String(html ?? '');
  const m = page.match(/window\.jobsList\s*=\s*(\{.*?\});\s*\n/);
  if (!m) throw new Error('recruiterflow: window.jobsList not found in the careers page');
  let list;
  try { list = JSON.parse(m[1]); } catch (err) { throw new Error(`recruiterflow: window.jobsList is not valid JSON — ${err.message}`); }

  // The location grouping is [locationName, [job, ...]]; in the other groupings `details` is the city.
  const locations = new Map();
  for (const [name, rows] of Array.isArray(list?.location) ? list.location : []) {
    for (const row of Array.isArray(rows) ? rows : []) if (row?.job_id != null) locations.set(row.job_id, String(name ?? '').trim());
  }
  const jobs = [];
  const seen = new Set();
  for (const key of ['department', 'group', 'location']) {
    for (const [, rows] of Array.isArray(list?.[key]) ? list[key] : []) {
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || row.job_id == null || row.job_id === '' || seen.has(row.job_id)) continue;
        const title = typeof row.job_name === 'string' ? row.job_name.trim() : '';
        const id = safeEncodeURIComponent(row.job_id);
        if (!title || id === null) continue;
        seen.add(row.job_id);
        const city = typeof row.details === 'string' ? row.details.trim() : '';
        jobs.push({
          title,
          url: `${ORIGIN}/${tenant}/jobs/${id}`,
          company,
          location: locations.get(row.job_id) || (key === 'location' ? '' : city),
          postedAt: toEpochMs(row.last_opened),
        });
      }
    }
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'recruiterflow',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `${ORIGIN}/${tenant}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`recruiterflow: cannot derive the tenant for ${entry.name} — set careers_url to https://recruiterflow.com/<tenant>/jobs or recruiterflow.tenant`);
    const html = await fetchTextWithRetry(ctx, `${ORIGIN}/${encodeURIComponent(tenant)}/jobs`, { redirect: 'error' });
    return parseRecruiterflowPage(html, entry.name, tenant);
  },
};
