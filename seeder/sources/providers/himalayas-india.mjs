// @ts-check
// Himalayas search API filtered to India (https://himalayas.app/jobs/api/search?country=India):
// worldwide-friendly jobs plus those naming India, whose timezone list covers IST (+5.5).
// The browse feed (providers/himalayas.mjs) cannot be filtered and is 20 jobs/page, so a
// 5-page walk yields ~1 India-open job; search ranks India-open first.
//
// TERMS (himalayas.app/api): same as himalayas.mjs - applicationLink unchanged, visible
// "via Himalayas" link, show only on our own site, never pass on to other boards/Google
// Jobs/LinkedIn, drop expired jobs. Limits: 60 req/min and 10k/day with a free key, one shared
// public allowance without. Entry: `max_pages` (default 5, cap 100), `country` (default India).
import { parseHimalayasResponse } from './himalayas.mjs';

const BASE = 'https://himalayas.app/jobs/api/search';
const IST = 5.5;

/** Empty locationRestrictions means worldwide; a timezone list without IST means not India-open. */
export function mapHimalayasIndia(json) {
  const out = [];
  for (const raw of Array.isArray(json?.jobs) ? json.jobs : []) {
    const tz = Array.isArray(raw?.timezoneRestrictions) ? raw.timezoneRestrictions : [];
    if (tz.length && !tz.includes(IST)) continue;
    const [job] = parseHimalayasResponse({ jobs: [raw] });
    if (!job) continue;
    if (!job.location) job.location = 'Worldwide';
    out.push(job);
  }
  return out;
}

export default {
  id: 'himalayas-india',
  detect: entry => (entry?.provider === 'himalayas-india' ? { url: BASE } : null),
  async fetch(entry, ctx) {
    const mp = entry?.max_pages;
    const maxPages = Number.isInteger(mp) && mp > 0 ? Math.min(mp, 100) : 5;
    const country = encodeURIComponent(entry?.country || 'India');
    const seen = new Set();
    const out = [];
    for (let page = 1; page <= maxPages; page++) {
      const json = await ctx.fetchJson(`${BASE}?country=${country}&sort=recent&page=${page}`, { redirect: 'error' });
      if (!json || !Array.isArray(json.jobs)) throw new Error('himalayas-india: unexpected API response');
      if (json.jobs.length === 0) break;
      for (const j of mapHimalayasIndia(json)) if (!seen.has(j.url)) { seen.add(j.url); out.push(j); }
    }
    return out;
  },
};
