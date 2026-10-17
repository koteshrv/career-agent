// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Keka provider — the public careers portal every Keka Hire customer gets at
// `https://<tenant>.keka.com/careers/`. One module for all tenants; the tenant
// is the subdomain of `careers_url`, auto-detected on `*.keka.com`.
//
// Two GETs, both what the portal itself does for a logged-out visitor:
//   1. the careers page, whose HTML names the organisation GUID
//      (`/ats/documents/<guid>/careerportal/`);
//   2. `/careers/api/embedjobs/default/active/<guid>`, one JSON array with
//      every open job and its full description. No pagination.
// `keka: { orgId }` skips step 1.

import { fetchJsonWithRetry, fetchTextWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORG_IN_PAGE_RE = /\/ats\/documents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/careerportal\//i;

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** `https://<tenant>.keka.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.keka\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || m[1] === 'www') return null;
    return `https://${m[1]}.keka.com`;
  } catch {
    return null;
  }
}

/** Organisation GUID from the careers page HTML, or null. Exported for tests. */
export function parseOrgId(html) {
  const m = typeof html === 'string' ? ORG_IN_PAGE_RE.exec(html) : null;
  return m ? m[1] : null;
}

function formatLocation(list) {
  if (!Array.isArray(list)) return '';
  return list
    .map((l) => [...new Set([l?.city || l?.name, l?.state, l?.countryName].map((p) => String(p || '').trim()).filter(Boolean))].join(', '))
    .filter(Boolean)
    .join(' | ');
}

/**
 * Normalize the embedjobs array. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin
 * @returns {import('./_types.js').Job[]}
 */
export function parseKekaJobs(json, company, origin) {
  if (json == null) return [];
  if (!Array.isArray(json)) throw new Error(`keka: expected a JSON array of jobs, got ${typeof json} with keys [${Object.keys(json).join(', ')}]`);
  const jobs = [];
  const seen = new Set();
  for (const row of json) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '' || seen.has(row.id)) continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    seen.add(row.id);
    const job = {
      title,
      url: `${origin}/careers/jobdetails/${id}`,
      company,
      location: formatLocation(row.jobLocations),
      postedAt: toEpochMs(row.publishedOn),
    };
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'keka',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/careers/` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`keka: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.keka.com/careers/`);

    let orgId = entry.keka?.orgId;
    if (orgId != null && !GUID_RE.test(String(orgId))) throw new Error(`keka: keka.orgId for ${entry.name} is not a GUID`);
    if (!orgId) {
      const html = await fetchTextWithRetry(ctx, `${origin}/careers/`, { headers: { accept: 'text/html' }, redirect: 'error' });
      orgId = parseOrgId(html);
    }

    // Newer careers pages (seen 2026-10: inito, wingify, scrut) carry no org id;
    // their SPA reads the same job array from the tenant-scoped feed instead.
    const feed = orgId ? `${origin}/careers/api/embedjobs/default/active/${orgId}` : `${origin}/careers/api/jobs/default/active`;
    const json = await fetchJsonWithRetry(ctx, feed, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      timeoutMs: 30_000, // every job with its full description in one response
    });
    return parseKekaJobs(json, entry.name, origin);
  },
};
