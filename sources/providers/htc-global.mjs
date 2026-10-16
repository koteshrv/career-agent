// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HTC Global Services provider — the two job boards behind htcinc.com/careers
// (a WordPress theme PHP proxy; GET, no auth). India and US are separate
// endpoints and the whole board of each comes back in one response, so there
// is no pagination. Single company on fixed hosts: reachable only by an
// explicit `provider: htc-global`, no entry keys. Both boards are pulled and
// de-duplicated by job URL; if one board fails the other is still returned.
//
// `job_description` is a ~300 char plain-text teaser carried in the list, kept
// as the description.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const BASE = 'https://www.htcinc.com/wp-content/themes/himalayas-child/';
const BOARDS = ['job-api-proxy.php', 'job-api-proxy-us.php']; // India, US
const JOB_URL = 'https://www.htcinc.com/job-detail/?jobcode=';
const MAX_ROWS = 5000; // own ceiling on one board's rows
const BOARD_TIMEOUT_MS = 30_000; // the US board is ~600 KB
const INTER_BOARD_DELAY_MS = 200;

// "09/25/2026" → epoch ms; anything else is omitted.
function toEpochMs(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(value ?? '').trim());
  if (!m) return undefined;
  const ms = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  const d = new Date(ms);
  return d.getUTCMonth() === Number(m[1]) - 1 && d.getUTCDate() === Number(m[2]) ? ms : undefined;
}

const strings = (v) => (Array.isArray(v) ? v.map(s => String(s ?? '').trim()).filter(Boolean) : []);

// "Chennai, Tamil Nadu (also Hyderabad, Mumbai)"; a row groups many cities.
function formatLocation(row) {
  const city = String(row?.location_name ?? '').trim();
  const primary = [city, String(row?.state_name ?? '').trim()].filter(Boolean).join(', ');
  const others = [...new Set(strings(row?.location_names_list))].filter(c => c !== city);
  return others.length ? `${primary} (also ${others.join(', ')})`.trim() : primary;
}

/**
 * Normalize one board response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null }}
 */
export function parseHtcResponse(json, company) {
  if (json == null) return { jobs: [], total: null };
  const data = json?.data;
  if (!data || typeof data !== 'object') {
    throw new Error(`htc-global: expected data.jobs, got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(data.jobs) ? data.jobs.slice(0, MAX_ROWS) : [];
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.job_title === 'string' ? row.job_title.trim() : '';
    const id = row?.requisition_number == null ? '' : String(row.requisition_number).trim();
    if (!title || !id) continue;
    const seg = safeEncodeURIComponent(id);
    if (seg === null) continue;
    const job = { title, url: JOB_URL + seg, company, location: formatLocation(row), postedAt: toEpochMs(row.posted_date) };
    const description = htmlToText(row.job_description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof data.total_jobs === 'number' ? data.total_jobs : null };
}

/** @type {Provider} */
export default {
  id: 'htc-global',

  detect(entry) {
    return entry?.provider === 'htc-global' ? { url: BASE + BOARDS[0] } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'HTC Global Services';
    const probing = Number(ctx?.maxPages) > 0;
    const boards = probing ? BOARDS.slice(0, Number(ctx.maxPages)) : BOARDS;
    const jobs = [];
    const seen = new Set();

    for (let i = 0; i < boards.length; i++) {
      if (i > 0) await sleep(INTER_BOARD_DELAY_MS, ctx);
      let parsed;
      try {
        const json = await fetchJsonWithRetry(ctx, BASE + boards[i], {
          headers: { accept: 'application/json', referer: 'https://www.htcinc.com/careers/' },
          redirect: 'error',
          timeoutMs: BOARD_TIMEOUT_MS,
        });
        parsed = parseHtcResponse(json, company);
      } catch (err) {
        // A probe, or the very first board, must surface the failure; otherwise keep what we have.
        if (probing || i === 0) throw err;
        console.warn(`⚠️ htc-global: ${boards[i]} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        continue;
      }
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
    }
    return jobs;
  },
};
