// RippleHire career-site provider — the public candidate job search that
// every `<tenant>.ripplehire.com/candidate/` board calls (zero-auth POST).
//
// Entry keys:
//   careers_url        https://<tenant>.ripplehire.com[/candidate/?token=...]
//   ripplehire.token   the board token (else read from careers_url ?token=)
//   keywords           optional search terms (default: everything, `*:*`)
//   max_pages          optional page limit (100 jobs per page)
//
// API: POST https://<tenant>.ripplehire.com/candidate/candidatejobsearch
//   form body: careerSiteUrlParams=<JSON {page,search,token,source,pagesize}>&lang=en
//   Response is XML on every tenant seen live (a JSON shape is still accepted):
//   <JobPageVO><totalJobCount>N</totalJobCount><jobVoList><jobVoList>…job…</jobVoList>…
//   Per job: jobSeq (id), jobTitle, locations (city list), jobLocation (country;
//   EMPTY on some tenants, e.g. Tata Technologies — `locations` is the only
//   place the location lives there). No posting date is populated.

import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST_RE = /^[a-z0-9-]+\.ripplehire\.com$/i;
const PAGE_SIZE = 100;           // the site asks for 10; 100 is honoured (Axis Bank: 10,000+ postings)
const MAX_PAGES = 500;            // hard ceiling on requests, whatever page size the server honours
const INTER_PAGE_DELAY_MS = 250;

// Boards carry an evergreen "Can't see the right job to apply to? Upload your
// CV here" row — a CV drop box, not a posting.
const PSEUDO_POSTING_RE = /\bupload your (cv|resume)\b/i;

const text = (v) => decodeEntities(Array.isArray(v) ? v.join(', ') : String(v ?? '')).trim();

// City list + country, exact-duplicate segments removed ("Houston - Texas - USA,
// Houston - Texas - USA" is how multi-opening rows come back) along with the
// unfilled-dropdown placeholder "Select Location" some tenants store.
function assembleLocation(locations, country) {
  const parts = [text(locations), text(country)].join(',').split(',').map((s) => s.trim())
    .filter((s) => s && !/^select location$/i.test(s));
  return [...new Set(parts)].join(', ');
}

function xmlRows(xml) {
  const rows = [];
  for (const [, inner] of xml.matchAll(/<jobVoList>([\s\S]*?)<\/jobVoList>/g)) {
    const get = (tag) => inner.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`))?.[1] ?? '';
    const id = get('jobSeq') || get('reqId') || get('jobId');
    if (!id) continue; // empty-list wrapper, not a job row
    rows.push({
      id,
      title: get('jobTitle') || get('title'),
      locations: get('locations'),
      country: get('jobLocation') || get('location'),
    });
  }
  return rows;
}

function jsonRows(data) {
  const obj = data?.data || data;
  const list = obj?.jobVoList || obj?.candidateJobDTO || obj?.candidateJobFilterDTO;
  if (!Array.isArray(list)) return [];
  return list.filter((j) => j && typeof j === 'object').map((j) => ({
    id: j.jobSeq ?? j.reqId ?? j.jobId ?? '',
    title: j.jobTitle ?? j.title,
    locations: j.locations,
    country: j.jobLocation ?? j.location,
  }));
}

/**
 * Pure parser for one search page. `rows` is the raw row count (pagination must
 * not see dropped rows); `jobs` are the usable postings.
 *
 * @param {string} body
 * @returns {{ rows: number, total: number, jobs: Array<{id:string, title:string, location:string}> }}
 */
export function parseRippleHirePage(body) {
  const src = typeof body === 'string' ? body.trim() : '';
  if (!src) return { rows: 0, total: 0, jobs: [] };
  let raw;
  let total;
  if (src.startsWith('<')) {
    if (!src.includes('JobPageVO')) throw new Error(`ripplehire: unexpected response: ${src.slice(0, 80)}`);
    raw = xmlRows(src);
    total = Number(src.match(/<totalJobCount>(\d+)<\/totalJobCount>/)?.[1]);
  } else {
    let data;
    try { data = JSON.parse(src); } catch { throw new Error(`ripplehire: unexpected response: ${src.slice(0, 80)}`); }
    raw = jsonRows(data);
    total = Number((data?.data || data)?.totalJobCount);
  }
  const jobs = [];
  for (const row of raw) {
    const id = text(row.id);
    const title = text(row.title);
    if (!id || !title || PSEUDO_POSTING_RE.test(title)) continue;
    jobs.push({ id, title, location: assembleLocation(row.locations, row.country) });
  }
  return { rows: raw.length, total: Number.isFinite(total) ? total : 0, jobs };
}

export default {
  id: 'ripplehire',

  async fetch(entry, ctx) {
    const rawUrl = entry.careers_url || entry.url;
    let origin;
    try { origin = new URL(rawUrl); } catch { throw new Error(`ripplehire: invalid careers_url: ${rawUrl}`); }
    if (origin.protocol !== 'https:' || !HOST_RE.test(origin.hostname)) {
      throw new Error(`ripplehire: untrusted URL "${rawUrl}" — must be https://<tenant>.ripplehire.com`);
    }
    const token = entry.ripplehire?.token || origin.searchParams.get('token');
    const urlToken = token ? safeEncodeURIComponent(token) : null;
    if (!urlToken) throw new Error(`ripplehire: missing 'token' in entry.ripplehire or careers_url: ${rawUrl}`);

    const base = `https://${origin.hostname}`;
    const maxPages = Number.isInteger(entry.max_pages) && entry.max_pages > 0
      ? Math.min(entry.max_pages, MAX_PAGES)
      : MAX_PAGES;
    const keywords = Array.isArray(entry.keywords) && entry.keywords.length ? entry.keywords : ['*:*'];

    const jobs = [];
    const seen = new Set();
    for (const search of keywords) {
      // Count the rows each page really returned: a tenant that ignores
      // `pagesize` and serves 10 must not end the walk early.
      let fetchedRows = 0;
      for (let page = 0; page < maxPages; page++) {
        if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
        const params = { page, search, token, source: 'CAREERSITE', pagesize: PAGE_SIZE };
        const body = await fetchTextWithRetry(ctx, `${base}/candidate/candidatejobsearch`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            accept: 'application/xml, application/json, */*',
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          },
          body: `careerSiteUrlParams=${encodeURIComponent(JSON.stringify(params))}&lang=en`,
        });
        const parsed = parseRippleHirePage(body);
        for (const job of parsed.jobs) {
          const id = safeEncodeURIComponent(job.id);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          jobs.push({
            title: job.title,
            url: `${base}/candidate/?token=${urlToken}&lang=en&source=CAREERSITE#detail/job/${id}`,
            company: entry.name,
            location: job.location,
          });
        }
        // Stop on an empty page or once the reported total is covered. A short
        // page is NOT the end: it is counted on raw rows, and rows get dropped.
        if (parsed.rows === 0) break;
        fetchedRows += parsed.rows;
        if (parsed.total && fetchedRows >= parsed.total) break;
      }
    }
    return jobs;
  },
};
