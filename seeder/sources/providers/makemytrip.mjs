// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// MakeMyTrip provider — the JSON feed behind careers.makemytrip.com
// (one GET, whole board, no auth). Single company on a fixed host, so it is
// reachable only by an explicit `provider: makemytrip`.
//
// The feed fronts a Darwinbox tenant and also carries rows flagged for the
// internal and referral boards; only rows with `post_on_careers_page` set —
// what the public page lists — are returned. No description in the list.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://careers.makemytrip.com/api/jobs';
const JOB_URL = 'https://careers.makemytrip.com/prod/opportunity/';

/** 'DD-MM-YYYY HH:mm:ss' in IST → epoch ms, or undefined. */
function toEpochMs(value) {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return undefined;
  const parsed = Date.parse(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Normalize the feed. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseMakeMyTripJobs(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || !('allJobs' in json)) {
    throw new Error(`makemytrip: expected allJobs, got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(json.allJobs)) return [];
  const jobs = [];
  const seen = new Set();
  for (const row of json.allJobs) {
    if (!row || !row.post_on_careers_page) continue;
    const title = typeof row.job_title === 'string' ? row.job_title.trim() : '';
    if (!title || !row.job_id || seen.has(row.job_id)) continue;
    const id = safeEncodeURIComponent(row.job_id);
    const slug = safeEncodeURIComponent(title.toLowerCase().replace(/\s+/g, '-'));
    if (id === null || slug === null) continue;
    seen.add(row.job_id);
    const location = Array.isArray(row.location) ? row.location.filter(Boolean).join(' | ') : String(row.location_country || '');
    jobs.push({
      title,
      url: `${JOB_URL}${id}/${slug}`,
      company,
      location,
      postedAt: toEpochMs(row.job_created_timestamp),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'makemytrip',

  detect(entry) {
    return entry?.provider === 'makemytrip' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, { headers: { accept: 'application/json' }, redirect: 'error' });
    return parseMakeMyTripJobs(json, entry.name || 'MakeMyTrip');
  },
};
