// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// M2P Fintech — careers.m2pfintech.com/api/job-list (what the Next.js
// /view-jobs page fetches client-side). The API answers
// {"status":0,"message":"IP not allowed"} for some requests, intermittently
// (observed via VPN, 1 in ~3), so status 0 is retried a few times and then
// fails loudly rather than looking like an empty board.
// Explicit `provider: m2pfintech` only. List payload has no description.
import { fetchJsonWithRetry } from './_http.mjs';

const API_URL = 'https://careers.m2pfintech.com/api/job-list/';
const JOB_URL = 'https://careers.m2pfintech.com/job-description/';
const TRIES = 6;

/** "22-10-2026 17:17:59" (dd-mm-yyyy, IST) -> epoch ms */
function parseStamp(s) {
  const m = /^(\d{2})-(\d{2})-(\d{4})(?: (\d{2}):(\d{2}):(\d{2}))?/.exec(String(s ?? ''));
  if (!m) return undefined;
  const t = Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) - 330 * 60_000;
  return Number.isFinite(t) ? t : undefined;
}

/** @param {any} json @param {string} company */
export function parseM2pResponse(json, company) {
  if (!json || json.status !== 1 || !Array.isArray(json.data)) {
    throw new Error(`m2pfintech: ${json?.message || 'unexpected job-list response'}`);
  }
  const jobs = [];
  const seen = new Set();
  for (const r of json.data) {
    const title = typeof r?.job_title === 'string' ? r.job_title.trim() : '';
    const id = typeof r?.job_id === 'string' ? r.job_id : '';
    if (!title || !id || seen.has(id) || r.post_on_careers_page === 0) continue;
    seen.add(id);
    const loc = Array.isArray(r.location) && r.location.length ? r.location.join('; ')
      : Array.isArray(r.location_city) ? r.location_city.join('; ') : '';
    const postedAt = parseStamp(r.job_created_timestamp);
    jobs.push({
      title,
      url: JOB_URL + encodeURIComponent(id),
      company,
      location: loc.replace(/\s*\([A-Z]+\)/g, '') + (r.is_remote ? ' (Remote)' : ''),
      ...(postedAt ? { postedAt } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'm2pfintech',
  detect: (entry) => (entry?.provider === 'm2pfintech' ? { url: API_URL } : null),
  async fetch(entry, ctx) {
    let json;
    let err;
    for (let i = 0; i < TRIES; i++) {
      try {
        json = await fetchJsonWithRetry(ctx, API_URL, { headers: { accept: 'application/json' } });
        if (json?.status === 1) break;
      } catch (e) { err = e; } // intermittent 500s too
      if (ctx.sleep) await ctx.sleep(2500);
    }
    if (json?.status !== 1 && err) throw err;
    return parseM2pResponse(json, entry.name || 'M2P Fintech');
  },
};
