// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Jobsoid provider (→ tracked_companies) — the public careers API every
// Jobsoid customer portal exposes at `https://<tenant>.jobsoid.com/api/v1/jobs`
// (GET, no auth, one JSON array with every open job and its full description
// inline — no pagination). The tenant is the subdomain of `careers_url`,
// auto-detected on `*.jobsoid.com`.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Platform subdomains that are never a customer portal.
const NON_TENANTS = new Set(['www', 'api', 'app', 'portal', 'help', 'status', 'static', 'assets', 'demo']);

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** `https://<tenant>.jobsoid.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.jobsoid\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || NON_TENANTS.has(m[1])) return null;
    return `https://${m[1]}.jobsoid.com`;
  } catch {
    return null;
  }
}

function formatLocation(location) {
  if (!location || typeof location !== 'object') return '';
  return [...new Set([location.city || location.title, location.state, location.country]
    .map((p) => String(p || '').trim())
    .filter(Boolean))].join(', ');
}

/** The payload's own hostedUrl, but only when it points back at the tenant. */
function resolveJobUrl(row, origin) {
  try {
    const u = new URL(row.hostedUrl);
    if (u.protocol === 'https:' && `https://${u.hostname}` === origin) return row.hostedUrl;
  } catch { /* fall through to the built URL */ }
  const id = safeEncodeURIComponent(row.id);
  return id === null ? null : `${origin}/j/${id}`;
}

/**
 * Normalize the /api/v1/jobs array. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin
 * @returns {import('./_types.js').Job[]}
 */
export function parseJobsoidJobs(json, company, origin) {
  if (json == null) return [];
  if (!Array.isArray(json)) throw new Error(`jobsoid: expected a JSON array of jobs, got ${typeof json} with keys [${Object.keys(json).join(', ')}]`);
  const jobs = [];
  const seen = new Set();
  for (const row of json) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '' || seen.has(row.id)) continue;
    const url = resolveJobUrl(row, origin);
    if (!url) continue;
    seen.add(row.id);
    const job = {
      title,
      url,
      company,
      location: formatLocation(row.location),
      postedAt: toEpochMs(row.postedDate),
    };
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'jobsoid',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/api/v1/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`jobsoid: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.jobsoid.com/`);
    const json = await fetchJsonWithRetry(ctx, `${origin}/api/v1/jobs`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      timeoutMs: 30_000, // every job with its full description in one response
    });
    return parseJobsoidJobs(json, entry.name, origin);
  },
};
