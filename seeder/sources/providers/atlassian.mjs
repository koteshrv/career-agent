// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Atlassian provider — the public JSON feed behind
// atlassian.com/company/careers/all-jobs (one GET returns the whole board as
// an array, ~350 roles, no auth, no pagination). Single company on a fixed
// host, so there is no URL to detect: reachable only by an explicit
// `provider: atlassian`. No entry keys beyond `name`.
//
// The feed carries the description for free (overview / responsibilities /
// qualifications). Its only date is `portalJobPost.updatedDate` — a
// last-updated stamp with no timezone, not a posting date — so `postedAt` is
// left unset.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://www.atlassian.com/endpoint/careers/listings';
const JOB_URL = 'https://www.atlassian.com/company/careers/details/';

/**
 * Normalize the feed. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseAtlassianResponse(json, company) {
  if (json == null) return [];
  if (!Array.isArray(json)) {
    throw new Error(`atlassian: expected a top-level array, got ${typeof json} with keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  const jobs = [];
  const seen = new Set();
  for (const item of json) {
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (!title || item?.id == null || item.id === '') continue;
    const seg = safeEncodeURIComponent(item.id);
    if (seg === null || seen.has(seg)) continue;
    seen.add(seg);
    const description = htmlToText(
      [item.overview, item.responsibilities, item.qualifications].filter(s => typeof s === 'string').join(' '),
    );
    jobs.push({
      title,
      url: JOB_URL + seg,
      company,
      // Feed strings look like "Bengaluru - India -   Bengaluru,  560071 India".
      location: (Array.isArray(item.locations) ? item.locations : [])
        .filter(l => typeof l === 'string')
        .map(l => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('; '),
      ...(description ? { description } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'atlassian',

  detect(entry) {
    return entry?.provider === 'atlassian' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      timeoutMs: 30_000, // one ~2.4 MB body
    });
    return parseAtlassianResponse(json, entry.name || 'Atlassian');
  },
};
