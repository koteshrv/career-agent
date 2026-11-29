// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HAL (Hindustan Aeronautics Limited) career notices — tracked_companies:
// (one employer, every division). Fixed host, so reachable only by an
// explicit `provider: hal`.
//
// hal-india.co.in/career is an Angular app over a WordPress REST API:
//   POST backend/wp-json/hal/v1/career         → { career: [{ id, division, title, floated_date, activeupto }] }
//   POST backend/wp-json/hal/v1/career_detail  (id) → { career: [{ description, job_url, file: { file: [{ filename }] } }] }
// The list holds only notices still within their display window (activeupto),
// results and shortlists included; those are dropped (isNotAnOpening).
// The site's detail route carries the id in router state, not the URL, so a
// notice has no page of its own: the row URL is its advert PDF (English one
// when there are two), else its application link. That needs one detail call
// per notice, made only for notices that pass the tech filter (all of them
// with `all_posts: true`); a probe makes at most one.
//
// robots.txt allows everything but /cgi-bin/, checked 2026-10-18.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, isOpen, findCity, isNotAnOpening, filterTech, formatDate } from './_india-gov.mjs';

const API = 'https://hal-india.co.in/backend/wp-json/hal/v1';
const DETAIL_DELAY_MS = 2000;
const MAX_DETAILS = 60;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** urlencoded POST: WordPress reads it the same as the app's FormData. */
const post = (fields) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams({ lang: 'en', ...fields }).toString(),
  redirect: /** @type {'error'} */ ('error'),
  timeoutMs: 30_000,
});

/**
 * The notice list. Exported for tests.
 * @param {any} body
 * @returns {{ id: string, division: string, title: string, postedAt?: number, closingAt?: number }[]}
 */
export function parseHalList(body) {
  if (body == null || (typeof body === 'object' && !Object.keys(body).length)) return [];
  if (typeof body !== 'object' || !('career' in body)) {
    throw new Error(`hal: career response has no "career" key (got ${typeof body === 'object' ? Object.keys(body).join(', ') : typeof body})`);
  }
  if (body.career == null) return [];
  if (!Array.isArray(body.career)) throw new Error('hal: "career" is not an array');
  return body.career
    .map((c) => ({
      id: String(c?.id ?? '').trim(),
      division: clean(c?.division),
      title: clean(c?.title),
      postedAt: parseIndianDate(c?.floated_date),
      closingAt: parseIndianDate(c?.activeupto),
    }))
    .filter((n) => /^\d+$/.test(n.id) && n.title);
}

const httpsUrl = (raw) => {
  try {
    const u = new URL(String(raw ?? '').trim());
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};

/**
 * `{ url, description }` from a career_detail response, or null when it names
 * no usable link. Exported for tests.
 * @param {any} body
 */
export function parseHalDetail(body) {
  const d = Array.isArray(body?.career) ? body.career[0] : null;
  if (!d) return null;
  const files = (Array.isArray(d.file?.file) ? d.file.file : [])
    .map((f) => httpsUrl(f?.filename))
    .filter((u) => u && new URL(u).hostname === 'hal-india.co.in');
  const pdf = files.find((u) => !/hindi/i.test(u)) ?? files[0];
  const url = pdf ?? httpsUrl(d.job_url);
  return url ? { url, description: clean(d.description) } : null;
}

/** @type {Provider} */
export default {
  id: 'hal',

  detect(entry) {
    return entry?.provider === 'hal' ? { url: `${API}/career` } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Hindustan Aeronautics Limited';
    const probing = Number(ctx?.maxPages) > 0;
    const now = Date.now();
    const notices = parseHalList(await fetchJsonWithRetry(ctx, `${API}/career?lang=en`, post({})))
      .filter((n) => isOpen(n, now) && !isNotAnOpening(n.title));
    // Filter before the detail calls, so only the wanted notices cost a request.
    const wanted = filterTech('hal', entry, notices);

    const jobs = [];
    const limit = probing ? 1 : MAX_DETAILS;
    for (const [i, n] of wanted.slice(0, limit).entries()) {
      await sleep(DETAIL_DELAY_MS, ctx);
      let detail;
      try {
        detail = parseHalDetail(await fetchJsonWithRetry(ctx, `${API}/career_detail?lang=en`, post({ id: n.id })));
      } catch (err) {
        if (probing) throw err;
        console.warn(`hal: detail for notice ${n.id} failed (${err.message}) — skipped`);
        continue;
      }
      if (!detail) continue;
      jobs.push({
        title: n.title,
        url: detail.url,
        company,
        location: findCity(`${n.division} ${n.title}`),
        postedAt: n.postedAt,
        closingAt: n.closingAt,
        description: [
          `${n.division ? `${n.division}: ` : ''}${detail.description || n.title}.`,
          n.postedAt !== undefined && `Floated ${formatDate(n.postedAt)}.`,
          n.closingAt !== undefined && `Active up to ${formatDate(n.closingAt)}.`,
        ].filter(Boolean).join(' '),
      });
      if (i + 1 === MAX_DETAILS && wanted.length > MAX_DETAILS) console.warn(`hal: stopped after ${MAX_DETAILS} of ${wanted.length} notices`);
    }
    return jobs;
  },
};
