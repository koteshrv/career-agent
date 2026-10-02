// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Zoho Recruit provider — the public career page every Zoho Recruit tenant
// serves at `https://<host>/jobs/<pageName>`. The page embeds the complete
// list of openings as entity-escaped JSON in `<input type="hidden" id="jobs">`;
// the site's own script reads that input once and makes no list XHR, so there
// is no pagination and the whole pull is one GET.
//
// Tenant = host + career-page name, both taken from `careers_url`:
//
//   { "company": "Acme", "provider": "zohorecruit",
//     "careers_url": "https://acme.zohorecruit.com/jobs/Careers" }
//
// A URL without a `/jobs/<pageName>` path resolves to the default page name
// `Careers`. `detect()` claims only `*.zohorecruit.<tld>` hosts; a branded
// domain (careers.example.com) is fetched only when the entry says
// `provider: zohorecruit` explicitly, and then only for a public-looking
// https hostname (no IP literal, port, credentials or internal name).
//
// Which fields a row carries is tenant configuration: City / State / Country
// (or a custom Country1), Date_Opened and Job_Description are all optional.
// Job_Description is passed on only when the tenant embeds it in full — a
// teaser cut off with "..." is left for the JD fetcher.

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ZOHO_HOST_RE = /^[a-z0-9][a-z0-9-]*\.zohorecruit\.(?:com|in|eu|jp|ca|sa|com\.au|com\.cn)$/;
const DEFAULT_PAGE_NAME = 'Careers';
const TIMEOUT_MS = 30_000; // the page is ~1.8 MB of inline assets around the list
// A whole <input> tag, quoted attribute values allowed to contain '>'.
const INPUT_RE = /<input\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

/** Branded career domains: any public https hostname, nothing internal. */
function isPublicHostname(host) {
  if (!host.includes('.') || host.includes(':')) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  return !/(^|\.)localhost$|\.localdomain$|\.local$|\.internal$/.test(host);
}

/**
 * Canonical board URL (`https://<host>/jobs/<pageName>`) rebuilt from
 * `careers_url`, or null when the host is not allowed. Exported for tests.
 * @param {any} entry
 * @param {boolean} allowBranded - true only for an explicit `provider: zohorecruit`
 * @returns {string | null}
 */
export function resolveBoardUrl(entry, allowBranded) {
  const raw = entry?.careers_url;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try { parsed = new URL(raw.trim()); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!ZOHO_HOST_RE.test(host) && !(allowBranded && isPublicHostname(host))) return null;
  const page = parsed.pathname.match(/^\/jobs\/([^/]+)/i)?.[1] || DEFAULT_PAGE_NAME;
  return `https://${host}/jobs/${page}`;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

function formatLocation(row) {
  const parts = [row.City, row.State, str(row.Country) || row.Country1].map(str).filter(Boolean);
  const place = [...new Set(parts)].join(', ');
  if (row.Remote_Job !== true) return place;
  return place ? `${place} (Remote)` : 'Remote';
}

/**
 * Extract and normalize the embedded job list. Exported for tests.
 * @param {unknown} html
 * @param {string} boardUrl - canonical `https://<host>/jobs/<pageName>`
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseZohoRecruitPage(html, boardUrl, company) {
  if (typeof html !== 'string' || !html.trim()) return [];
  let raw = null;
  for (const m of html.matchAll(INPUT_RE)) {
    if (!/\sid=(["'])jobs\1/i.test(m[1])) continue;
    raw = m[1].match(/\svalue="([^"]*)"/i)?.[1] ?? m[1].match(/\svalue='([^']*)'/i)?.[1] ?? '';
    break;
  }
  if (raw === null) {
    const title = str(html.match(/<title>([^<]*)<\/title>/i)?.[1]);
    throw new Error(`zohorecruit: no <input id="jobs"> on ${boardUrl} (page title: "${title}") — wrong page name, or not a Zoho Recruit career page`);
  }
  let rows;
  try {
    rows = JSON.parse(decodeEntities(raw).trim() || '[]');
  } catch (err) {
    throw new Error(`zohorecruit: embedded jobs JSON on ${boardUrl} did not parse — ${err.message}`);
  }
  if (rows == null) return [];
  if (!Array.isArray(rows)) throw new Error(`zohorecruit: expected an array in <input id="jobs">, got ${typeof rows}`);

  const jobs = [];
  for (const row of rows) {
    // Publish:false + Keep_on_Career_Site:true is a closed opening the site
    // still lists under a "position filled" badge — not something to apply to.
    if (!row || typeof row !== 'object' || row.Publish === false) continue;
    const title = str(row.Posting_Title) || str(row.Job_Opening_Name);
    if (!title || row.id == null || row.id === '') continue;
    const seg = safeEncodeURIComponent(row.id);
    if (seg === null) continue;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      // The site links <id>/<title-slug>?source=CareerSite; the id alone serves
      // the same page and stays stable when a posting is retitled.
      url: `${boardUrl}/${seg}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.Date_Opened),
    };
    const teaser = str(row.Job_Description);
    if (teaser && !/(\.\.\.|…)$/.test(teaser)) job.description = htmlToText(row.Job_Description);
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'zohorecruit',

  detect(entry) {
    const url = resolveBoardUrl(entry, false);
    return url ? { url } : null;
  },

  async fetch(entry, ctx) {
    const boardUrl = resolveBoardUrl(entry, entry?.provider === 'zohorecruit');
    if (!boardUrl) {
      throw new Error(`zohorecruit: untrusted or invalid careers_url for ${entry?.name}: ${entry?.careers_url} (a branded domain needs an explicit provider: zohorecruit)`);
    }
    const html = await fetchTextWithRetry(ctx, boardUrl, {
      redirect: 'error',
      timeoutMs: TIMEOUT_MS,
      headers: { accept: 'text/html' },
    });
    return parseZohoRecruitPage(html, boardUrl, entry.name || '');
  },
};
