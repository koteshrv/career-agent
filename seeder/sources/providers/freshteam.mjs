// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Freshteam provider — the public jobs widget feed every Freshteam careers
// site serves at `https://<tenant>.freshteam.com/hire/widgets/jobs.json`
// (one GET, whole board, no auth). One module for all tenants; the tenant is
// the subdomain of `careers_url`, auto-detected on `*.freshteam.com`.
//
// The feed carries the full description, and a `branches` array that each
// job's `branch_id` points into for its location.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** `https://<tenant>.freshteam.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.freshteam\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || m[1] === 'www') return null;
    return `https://${m[1]}.freshteam.com`;
  } catch {
    return null;
  }
}

/**
 * Normalize the widget feed. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin
 * @returns {import('./_types.js').Job[]}
 */
export function parseFreshteamJobs(json, company, origin) {
  if (json == null) return [];
  if (typeof json !== 'object' || !('jobs' in json)) {
    throw new Error(`freshteam: expected jobs[], got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(json.jobs)) return [];
  const branches = new Map((Array.isArray(json.branches) ? json.branches : []).map((b) => [String(b?.id), b]));
  const jobs = [];
  const seen = new Set();
  for (const row of json.jobs) {
    if (!row || row.deleted === true) continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    // The feed's own posting link; only trusted when it stays on this tenant.
    const url = typeof row.url === 'string' && row.url.startsWith(`${origin}/jobs/`) ? row.url : '';
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    const branch = branches.get(String(row.branch_id));
    const place = String(branch?.location || [branch?.city, branch?.state, branch?.country_code].filter(Boolean).join(', ')).trim();
    const job = {
      title,
      url,
      company,
      location: row.remote === true ? (place ? `${place} (Remote)` : 'Remote') : place,
      postedAt: toEpochMs(row.created_at),
    };
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'freshteam',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`freshteam: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.freshteam.com/jobs`);
    const json = await fetchJsonWithRetry(ctx, `${origin}/hire/widgets/jobs.json`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      timeoutMs: 30_000,
    });
    return parseFreshteamJobs(json, entry.name, origin);
  },
};
