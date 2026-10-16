// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Cars24 provider — the JSON feed behind careers.cars24.com (one GET, whole
// board, no auth). Single company on a fixed host, so it is reachable only by
// an explicit `provider: cars24`.
//
// The careers page renders every row the feed returns (its header says "229
// roles"; the JS filters only on a missing id/title), including rows whose
// post_on_careers_page flag is 0, and each of those job pages opens. So, like
// the page, no flag filter is applied here. Location mirrors the page: the
// de-duplicated city list, falling back to the first full location string.
// No description in the list.

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://api.cars24.com/gw/plt/bffsvc/api/jobs';
const SITE = 'https://careers.cars24.com';

/** 'DD-MM-YYYY HH:mm:ss' in IST → epoch ms, or undefined. */
function toEpochMs(value) {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return undefined;
  const parsed = Date.parse(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const clean = (/** @type {any} */ list) =>
  (Array.isArray(list) ? list : []).filter(s => typeof s === 'string' && s.trim()).map(s => s.trim());

function formatLocation(row) {
  const cities = [...new Set(clean(row.location_city))];
  if (cities.length) return cities.join(' | ');
  return clean(row.location)[0] || String(row.location_country || '').trim();
}

/**
 * Normalize the feed. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseCars24Jobs(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || !('data' in json)) {
    throw new Error(`cars24: expected data, got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(json.data)) return [];
  const jobs = [];
  const seen = new Set();
  for (const row of json.data) {
    const title = typeof row?.job_title === 'string' ? row.job_title.trim() : '';
    if (!title || !row.job_id || seen.has(row.job_id)) continue;
    const id = safeEncodeURIComponent(row.job_id);
    // Same slug rule as the site's own link builder.
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (id === null || !slug) continue;
    seen.add(row.job_id);
    jobs.push({
      title,
      url: `${SITE}/${slug}/?id=${id}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.job_created_timestamp),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'cars24',

  detect(entry) {
    return entry?.provider === 'cars24' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, {
      headers: { accept: 'application/json', origin: SITE, referer: `${SITE}/` },
      redirect: 'error',
    });
    return parseCars24Jobs(json, entry.name || 'Cars24');
  },
};
