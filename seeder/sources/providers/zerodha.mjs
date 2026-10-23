// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Zerodha — careers.zerodha.com/api/jobs (the JSON the careers SPA renders as
// an accordion). One GET, no pagination. Explicit `provider: zerodha` only.
// The page has no per-job route; `?job=<name>` is a stable distinct URL.
import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';

const API_URL = 'https://careers.zerodha.com/api/jobs';
const SITE = 'https://careers.zerodha.com/';

/** @param {any} json @param {string} company */
export function parseZerodhaResponse(json, company) {
  if (!json || json.success !== true || !Array.isArray(json.data)) {
    throw new Error('zerodha: unexpected /api/jobs response');
  }
  const jobs = [];
  const seen = new Set();
  for (const r of json.data) {
    const title = typeof r?.job_title === 'string' ? r.job_title.trim() : '';
    const name = typeof r?.name === 'string' ? r.name.trim() : '';
    if (!title || !name || seen.has(name)) continue;
    seen.add(name);
    const description = htmlToText(r.description);
    jobs.push({
      title,
      url: `${SITE}?job=${encodeURIComponent(name)}`,
      company,
      // location is null in the feed; the head office is Bengaluru
      location: (typeof r.location === 'string' && r.location.trim()) || 'Bengaluru, India',
      ...(description ? { description } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'zerodha',
  detect: (entry) => (entry?.provider === 'zerodha' ? { url: API_URL } : null),
  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, { headers: { accept: 'application/json' }, redirect: 'error' });
    return parseZerodhaResponse(json, entry.name || 'Zerodha');
  },
};
