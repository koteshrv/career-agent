// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Urban Company provider — the public gateway behind
// careers.urbancompany.com/jobs (POST with an empty body, no auth, one response
// holds every open role with its JD, so there is nothing to paginate). Single
// company on a fixed host, so there is no URL to detect: reachable only by an
// explicit `provider: urbancompany`. No entry keys beyond `name`.
//
// The payload carries no posted date.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PROVIDER_ID = 'urbancompany';
const API_URL = 'https://www.urbanclap.com/api/v2/platform-gateway/getAllJobs';
const JOB_URL = 'https://careers.urbancompany.com/jobDetail?id=';

/**
 * Normalize the job list. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseUrbanCompanyResponse(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || Array.isArray(json)) throw new Error(`${PROVIDER_ID}: expected an object with jobs, got ${Array.isArray(json) ? 'array' : typeof json}`);
  const rows = json.jobs;
  if (rows == null) {
    if ('jobs' in json || Object.keys(json).length === 0) return [];
    throw new Error(`${PROVIDER_ID}: expected jobs, got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(rows)) throw new Error(`${PROVIDER_ID}: jobs is ${typeof rows}, not an array`);

  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.job_title === 'string' ? row.job_title.trim() : '';
    if (!title || typeof row.job_id !== 'string' || !row.job_id) continue;
    const seg = safeEncodeURIComponent(row.job_id);
    if (seg === null) continue;
    const job = {
      title,
      url: JOB_URL + seg,
      company,
      location: Array.isArray(row.location)
        ? row.location.filter(l => typeof l === 'string' && l.trim()).map(l => l.trim()).join(' | ')
        : '',
    };
    const description = htmlToText(row.job_description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: PROVIDER_ID,

  detect(entry) {
    return entry?.provider === PROVIDER_ID ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
      redirect: 'error',
    });
    return parseUrbanCompanyResponse(json, entry.name || 'Urban Company');
  },
};
