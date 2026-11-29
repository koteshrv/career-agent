// @ts-check
// Jobicy per-geo feeds (?geo=anywhere / apac, count=100). The unfiltered feed is the latest 50
// jobs of any region; Jobicy has no India geo, so the India-open ones are "Anywhere" and "APAC".
// TERMS: same as jobicy.mjs - credit Jobicy with a direct link, application buttons must use the
// feed `url`. Keep polling to about hourly. Entry: `geos` (default ["anywhere","apac"]).
import { parseJobicyResponse } from './jobicy.mjs';

const BASE = 'https://jobicy.com/api/v2/remote-jobs';
const OPEN = /anywhere|apac|asia|india|worldwide|global/i;

export default {
  id: 'jobicy-geo',
  detect: entry => (entry?.provider === 'jobicy-geo' ? { url: BASE } : null),
  async fetch(entry, ctx) {
    const geos = Array.isArray(entry?.geos) && entry.geos.length ? entry.geos : ['anywhere', 'apac'];
    const seen = new Set();
    const out = [];
    for (const geo of geos) {
      const json = await ctx.fetchJson(`${BASE}?count=100&geo=${encodeURIComponent(geo)}`, { redirect: 'error' });
      if (!json || !Array.isArray(json.jobs)) throw new Error('jobicy-geo: unexpected API response');
      for (const j of parseJobicyResponse(json, entry?.name || 'Jobicy')) {
        // APAC feed also holds Singapore/Japan-only rows; keep only region-wide ones.
        if (!seen.has(j.url) && OPEN.test(j.location)) { seen.add(j.url); out.push(j); }
      }
    }
    return out;
  },
};
