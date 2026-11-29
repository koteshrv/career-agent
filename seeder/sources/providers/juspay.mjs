// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Juspay provider — the JSON API the public careers page (juspay.io/careers)
// is built from: one GET, no pagination, no auth. Single company on a fixed
// host, so there is no URL to detect: reachable only by an explicit
// `provider: juspay`. No entry keys beyond `name`.
//
// The request carries `isGlobal=true` exactly as the careers page does, and
// only rows the page presents (is_global and opening_status both true) are
// kept. The endpoint has other rows behind other parameters; those are not on
// the public page and are deliberately never requested.
//
// The API has no posted-date field. `job_description_career` (markdown) comes
// free in the list payload.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';

const API_URL = 'https://joinus.juspay.in/api/careerJobOpening?limit=1000&isGlobal=true';
const JOB_URL = 'https://juspay.io/careers/';

/**
 * Normalize the API response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseJuspayResponse(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || !('allJobs' in json)) {
    throw new Error(`juspay: expected allJobs, got keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  const rows = Array.isArray(json.allJobs) ? json.allJobs : [];
  const jobs = [];
  const seen = new Set();
  for (const row of rows) {
    if (row?.opening_status !== true || row?.is_global !== true) continue;
    const title = typeof row.job_title === 'string' ? row.job_title.trim() : '';
    if (!title || typeof row.job_id !== 'string' || !row.job_id) continue;
    const seg = safeEncodeURIComponent(row.job_id);
    if (seg === null || seen.has(seg)) continue;
    seen.add(seg);
    const description = htmlToText(row.job_description_career);
    jobs.push({
      title,
      url: JOB_URL + seg,
      company,
      location: typeof row.job_location === 'string' ? row.job_location.trim() : '',
      ...(description ? { description } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'juspay',

  detect(entry) {
    return entry?.provider === 'juspay' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    return parseJuspayResponse(json, entry.name || 'Juspay');
  },
};
