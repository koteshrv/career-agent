// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// MediBuddy provider — hire.medibuddy.in/careers is a Qwikbuild-hosted SPA that
// reads one public JSON endpoint: `{ success, total, page, limit, data: [...] }`.
// No auth. Single company on a fixed app id, so explicit-only
// (`provider: medibuddy`, no entry keys beyond `name`).
//
// The endpoint pages by `page`/`limit`; limit=100 is accepted, and the walk
// follows `total` so a larger board still completes. The SPA links a posting
// as /careers/<slug>. The payload has no posted-date field.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://platform.qwikbuild.com/api/apps/v1/07140438-1e20-45f6-be5d-ff49d7bfff78/server/data/public/openings';
const JOB_URL = 'https://hire.medibuddy.in/careers/';
const LIMIT = 100;
const MAX_PAGES = 20;

/**
 * Normalize one API page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseMedibuddyRows(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || !Array.isArray(json.data)) {
    throw new Error(`medibuddy: expected data[], got keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  const jobs = [];
  for (const row of json.data) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    const seg = typeof row?.slug === 'string' && row.slug ? safeEncodeURIComponent(row.slug) : null;
    if (!title || seg === null) continue;
    jobs.push({
      title,
      url: JOB_URL + seg,
      company,
      location: typeof row.location === 'string' ? row.location.trim() : '',
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'medibuddy',

  detect(entry) {
    return entry?.provider === 'medibuddy' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'MediBuddy';
    const seen = new Set();
    const jobs = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const json = await fetchJsonWithRetry(ctx, `${API_URL}?page=${page}&limit=${LIMIT}`, {
        headers: { accept: 'application/json' },
        redirect: 'error',
      });
      const batch = parseMedibuddyRows(json, company);
      for (const j of batch) if (!seen.has(j.url)) { seen.add(j.url); jobs.push(j); }
      const total = Number(json?.total);
      if (!batch.length || !Number.isFinite(total) || page * LIMIT >= total) break;
    }
    return jobs;
  },
};
