// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// greytHR Hire provider — the public careers API behind every greytHR-hosted
// careers portal at `https://<tenant>.greythr.com/hire/jobs/`.
// One module for all tenants; the tenant is the subdomain of `careers_url`,
// auto-detected on `*.greythr.com`.
//
// Endpoints on the tenant host:
//   1. POST /hire/api/career/published_jobs/ (body: {}) returns every published
//      opening in one unpaginated array with description.
//   2. GET /hire/api/greythr/emp-category/ (best-effort) maps location IDs to names.
//   3. GET /hire/api/career/get_company_details/ returns company_name.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.greythr\.com$/i;
const RESERVED_SUBDOMAINS = new Set([
  'www', 'community', 'admin-help', 'ess-help', 'status', 'campaign',
  'app', 'api', 'hire', 'mail', 'static', 'cdn',
]);

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Tenant origin `https://<tenant>.greythr.com` from entry, or null when invalid.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveOrigin(entry) {
  const raw = entry?.careers_url || entry?.url || entry?.api;
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = HOST_RE.exec(u.hostname.toLowerCase());
    if (!m) return null;
    const sub = m[1];
    if (RESERVED_SUBDOMAINS.has(sub) || !TENANT_RE.test(sub)) return null;
    return `https://${sub}.greythr.com`;
  } catch {
    return null;
  }
}

/**
 * Maps greytHR job_type picklist to standard values.
 * @param {string} [jobType]
 * @returns {string | undefined}
 */
export function mapEmploymentType(jobType) {
  if (!jobType || typeof jobType !== 'string') return undefined;
  switch (jobType.trim().toLowerCase()) {
    case 'full-time':
    case 'full time':
      return 'full_time';
    case 'part-time':
    case 'part time':
      return 'part_time';
    case 'internship':
    case 'intern':
      return 'internship';
    case 'contract':
    case 'direct contract':
      return 'contract';
    default:
      return undefined;
  }
}

/**
 * Normalize the published_jobs array. Exported for tests.
 * @param {any} data
 * @param {string} company
 * @param {string} origin
 * @param {Record<string, string>} [categoryMap]
 * @returns {import('./_types.js').Job[]}
 */
export function parseGreythrJobs(data, company, origin, categoryMap = {}) {
  if (data == null) return [];
  if (!Array.isArray(data)) {
    throw new Error(`greythr: expected a JSON array of jobs in data, got ${typeof data}`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '') continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    // Locations
    let location = '';
    if (Array.isArray(row.locations) && row.locations.length > 0) {
      const names = row.locations
        .map(locId => (categoryMap[String(locId)] || '').trim())
        .filter(Boolean);
      location = [...new Set(names)].join('; ');
    }

    const slug = typeof row.slug === 'string' && row.slug.trim()
      ? safeEncodeURIComponent(row.slug.trim())
      : null;
    const url = typeof row.apply_url === 'string' && row.apply_url.trim()
      ? row.apply_url.trim()
      : `${origin}/hire/jobs/${slug || id}`;

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company: company || '',
      location,
      postedAt: toEpochMs(row.published_on_career_page || row.created_at),
    };

    if (row.is_remote === true) {
      job.workMode = 'remote';
    }

    const empType = mapEmploymentType(row.job_type);
    if (empType) {
      job.employmentType = empType;
    }

    const description = htmlToText(row.description);
    if (description) {
      job.description = description;
    }

    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'greythr',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/hire/jobs/` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) {
      throw new Error(`greythr: cannot derive tenant for ${entry?.name || entry?.company} — careers_url must be https://<tenant>.greythr.com/...`);
    }

    const company = entry.company || entry.name || '';
    const base = `${origin}/hire`;

    // 1. Fetch published jobs
    const listingUrl = `${base}/api/career/published_jobs/`;
    const listing = await fetchJsonWithRetry(ctx, listingUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: '{}',
      redirect: 'error',
      timeoutMs: 30_000,
    });

    if (listing == null) return [];
    const rows = Array.isArray(listing) ? listing : listing.data;
    if (rows == null) return [];

    // 2. Best-effort category lookup for locations
    let categoryMap = {};
    try {
      const cats = await fetchJsonWithRetry(ctx, `${base}/api/greythr/emp-category/`, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        timeoutMs: 10_000,
      });
      if (cats?.value && typeof cats.value === 'object') {
        for (const [k, v] of Object.entries(cats.value)) {
          if (v && typeof v === 'object' && typeof v.name === 'string') {
            categoryMap[k] = v.name;
          }
        }
      }
    } catch {
      // Category map is best-effort; failure should not break job ingestion
      categoryMap = {};
    }

    return parseGreythrJobs(rows, company, origin, categoryMap);
  },
};
