// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// JustDial provider — the careerList AJAX call behind
// justdial.com/cms/career-opportunities (one POST, whole board, no auth; the
// static page is empty because the list is filled client-side). Single company
// on a fixed host, so it is reachable only by an explicit `provider: justdial`.
//
// Each row carries the full HTML description, so `description` comes for free.
// The posting's HR login id and any contact details pasted into a description
// are never returned: emails and phone numbers are scrubbed from the text.
// Job URLs follow the page's own link builder (careers_new.js).

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://www.justdial.com/webcms_new/functions/cms/ajax_cms.php';
const JOB_BASE = 'https://www.justdial.com/cms/job-listing/';
const BODY = 'action=careerList&city=&deptid=&asynce=false';

// Mirrors the site's slug rule; `[()-/]` there is a range (the chars ( ) * + , - . /).
const slug = (/** @type {string} */ s) => s.replace(/\s+/g, '-').replace(/[()-/]+/g, '-').replace(/-+/g, '-');

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?\d{5}[\s-]?\d{5}\b/g;

function jobUrl(row, title) {
  const id = safeEncodeURIComponent(row.Jobid);
  const dept = safeEncodeURIComponent(slug(String(row.dept_name ?? '')));
  const name = safeEncodeURIComponent(slug(title));
  if (id === null || dept === null || name === null) return null;
  const cityRaw = String(row.jobcity ?? '');
  const city = safeEncodeURIComponent(slug(cityRaw.split(', ').length > 1 ? 'all-cities' : cityRaw));
  if (city === null) return null;
  const path = [city, dept, name].filter((p, i) => i > 0 || p).join('/');
  return `${JOB_BASE}${path}/jobid-${id}?jobid=${id}&jdlite=0`;
}

/**
 * Normalize the careerList response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseJustDialJobs(json, company) {
  if (json == null) return [];
  if (typeof json !== 'object' || !('results' in json)) {
    throw new Error(`justdial: expected results, got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(json.results)) return [];
  const jobs = [];
  const seen = new Set();
  for (const row of json.results) {
    const title = typeof row?.Jobtitle === 'string' ? row.Jobtitle.trim() : '';
    if (!title || !row.Jobid || seen.has(row.Jobid)) continue;
    const url = jobUrl(row, row.Jobtitle);
    if (url === null) continue;
    seen.add(row.Jobid);
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location: String(row.jobcity ?? '').split(',').map(s => s.trim()).filter(Boolean).join(' | '),
    };
    const description = htmlToText(row.jobdescription).replace(EMAIL_RE, '').replace(PHONE_RE, '').replace(/\s+/g, ' ').trim();
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'justdial',

  detect(entry) {
    return entry?.provider === 'justdial' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const json = await fetchJsonWithRetry(ctx, `${API_URL}?randno=${Date.now() % 1_000_000}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: BODY,
      redirect: 'error',
      timeoutMs: 30_000,
    });
    return parseJustDialJobs(json, entry.name || 'JustDial');
  },
};
