// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Dover provider (→ tracked_companies) — the public careers page every Dover
// customer gets at `https://app.dover.com/jobs/<slug>`. The page is a SPA;
// its data comes from two open JSON endpoints, which this module calls
// directly (both no-auth, confirmed live):
//   1. `GET /api/v1/careers-page-slug/<slug>` → `{ id, name, ... }`
//   2. `GET /api/v1/job-groups/<id>/job-groups` → `[{ name, jobs: [...] }]`
// Job URL: `https://app.dover.com/apply/<slug>/<jobId>`. The list payload has
// no description or date.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ORIGIN = 'https://app.dover.com';
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Client slug from careers_url (`https://app.dover.com/jobs/<slug>`), or null. */
export function resolveSlug(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port || u.hostname.toLowerCase() !== 'app.dover.com') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'jobs' || !parts[1]) return null;
    const slug = parts[1].toLowerCase();
    return SLUG_RE.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

function formatLocation(locations) {
  if (!Array.isArray(locations)) return '';
  return [...new Set(locations.map((l) => String(l?.name || '').trim()).filter(Boolean))].join(' | ');
}

/**
 * Normalize the job-groups array. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} slug
 * @returns {import('./_types.js').Job[]}
 */
export function parseDoverJobs(json, company, slug) {
  if (json == null) return [];
  if (!Array.isArray(json)) throw new Error(`dover: expected a JSON array of job groups, got ${typeof json} with keys [${Object.keys(json).join(', ')}]`);
  const jobs = [];
  const seen = new Set();
  for (const group of json) {
    if (!group || !Array.isArray(group.jobs)) continue;
    for (const row of group.jobs) {
      const title = typeof row?.title === 'string' ? row.title.trim() : '';
      if (!title || row.id == null || row.id === '' || seen.has(row.id)) continue;
      if (row.is_published === false || row.is_sample === true) continue;
      const id = safeEncodeURIComponent(row.id);
      if (id === null) continue;
      seen.add(row.id);
      jobs.push({
        title,
        url: `${ORIGIN}/apply/${encodeURIComponent(slug)}/${id}`,
        company,
        location: formatLocation(row.locations),
      });
    }
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'dover',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `${ORIGIN}/jobs/${slug}` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`dover: cannot derive the client for ${entry.name} — careers_url must be https://app.dover.com/jobs/<slug>`);

    const info = await fetchJsonWithRetry(ctx, `${ORIGIN}/api/v1/careers-page-slug/${encodeURIComponent(slug)}`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    const clientId = info?.id;
    if (typeof clientId !== 'string' || !GUID_RE.test(clientId)) {
      throw new Error(`dover: no client id for slug "${slug}" — got keys [${info && typeof info === 'object' ? Object.keys(info).join(', ') : typeof info}]`);
    }

    const groups = await fetchJsonWithRetry(ctx, `${ORIGIN}/api/v1/job-groups/${clientId}/job-groups`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    return parseDoverJobs(groups, entry.name, slug);
  },
};
