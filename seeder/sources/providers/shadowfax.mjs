// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Shadowfax — website-backend.shadowfax.in/api/shadowfax/careers/listofopenings,
// the bare GET the careers page makes (checked in the page's JS chunk: no
// parameters). `response` is null when nothing is open (verified 2026-10-24:
// totalRecords 0, the page shows "No job openings available"). Rows map as the
// page does: jobTitle, locationHierarchy (last ">" part), jobDetailUrl.
// Explicit `provider: shadowfax` only.
import { fetchJsonWithRetry } from './_http.mjs';

const API_URL = 'https://website-backend.shadowfax.in/api/shadowfax/careers/listofopenings';
const PAGE = 'https://www.shadowfax.in/careers';

/** @param {any} json @param {string} company */
export function parseShadowfaxResponse(json, company) {
  if (!json || typeof json !== 'object' || !('response' in json)) {
    throw new Error('shadowfax: unexpected listofopenings response');
  }
  if (!Array.isArray(json.response)) return [];
  const jobs = [];
  const seen = new Set();
  for (const r of json.response) {
    const title = typeof r?.jobTitle === 'string' ? r.jobTitle.trim() : '';
    if (!title) continue;
    const parts = String(r.locationHierarchy || '').split('>').map((s) => s.trim()).filter(Boolean);
    const link = typeof r.jobDetailUrl === 'string' && /^https:\/\//i.test(r.jobDetailUrl) ? r.jobDetailUrl : '';
    const url = link || `${PAGE}#${encodeURIComponent(r.jobId ?? r.id ?? title)}`;
    if (seen.has(url)) continue;
    seen.add(url);
    jobs.push({ title, url, company, location: parts.at(-1) || 'India' });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'shadowfax',
  detect: (entry) => (entry?.provider === 'shadowfax' ? { url: API_URL } : null),
  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, API_URL, { headers: { accept: 'application/json' }, redirect: 'error' });
    return parseShadowfaxResponse(json, entry.name || 'Shadowfax');
  },
};
