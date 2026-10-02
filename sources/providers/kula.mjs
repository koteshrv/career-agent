// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Kula provider — the public careers API behind every board hosted at
// `https://careers.kula.ai/<account>` (GET, paginated, no auth). One module
// for all tenants: the account is the first path segment of `careers_url`,
// auto-detected on careers.kula.ai, or `kula: { account }` with an explicit
// `provider: kula` for a company that only links to the board.
//
// The list payload carries the full job description for free.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ORIGIN = 'https://careers.kula.ai';
const PAGE_SIZE = 99; // what the board itself asks for
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 200;
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Account slug from `kula.account` or a careers.kula.ai URL; null when neither is usable. */
export function resolveAccount(entry) {
  const explicit = entry?.kula?.account;
  if (typeof explicit === 'string' && ACCOUNT_RE.test(explicit)) return explicit;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.hostname !== 'careers.kula.ai') return null;
    const seg = u.pathname.split('/').filter(Boolean)[0] || '';
    return ACCOUNT_RE.test(seg) ? seg : null;
  } catch {
    return null;
  }
}

const slugify = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * Normalize one page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} account
 * @returns {{ jobs: import('./_types.js').Job[], pages: number, rows: number }}
 */
export function parseKulaResponse(json, company, account) {
  if (json == null) return { jobs: [], pages: 1, rows: 0 };
  if (typeof json !== 'object' || !('data' in json)) {
    throw new Error(`kula: expected data[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(json.data) ? json.data : [];
  const jobs = [];
  for (const row of rows) {
    if (!row || row.listed === false || row.is_confidential === true) continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '') continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    const slug = slugify(title);
    const offices = Array.isArray(row.ats_job?.offices) ? row.ats_job.offices : [];
    const location = [...new Set(offices.map((o) => String(o?.location || o?.name || '').trim()).filter(Boolean))].join(' | ');
    const job = {
      title,
      url: `${ORIGIN}/${account}/${id}${slug ? `-${slug}` : ''}`,
      company,
      location,
      postedAt: toEpochMs(row.launch_at),
    };
    const description = htmlToText(row.ats_job?.job_description);
    if (description) job.description = description;
    jobs.push(job);
  }
  const pages = Number.isInteger(json.meta?.pages) && json.meta.pages > 0 ? json.meta.pages : 1;
  return { jobs, pages, rows: rows.length };
}

/** @type {Provider} */
export default {
  id: 'kula',

  detect(entry) {
    if (entry?.provider === 'kula') return resolveAccount(entry) ? { url: `${ORIGIN}/${resolveAccount(entry)}` } : null;
    const account = resolveAccount({ careers_url: entry?.careers_url });
    return account ? { url: `${ORIGIN}/${account}` } : null;
  },

  async fetch(entry, ctx) {
    const account = resolveAccount(entry);
    if (!account) throw new Error(`kula: cannot derive the board account for ${entry.name} — set careers_url to https://careers.kula.ai/<account> or kula.account`);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `${ORIGIN}/api/internal/ats_job_posts?accountName=${encodeURIComponent(account)}&page=${page}&type=ats_job_post.index&items=${PAGE_SIZE}`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, { headers: { accept: 'application/json' }, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ kula: ${entry.name} page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const parsed = parseKulaResponse(json, entry.name, account);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (parsed.rows === 0 || page >= parsed.pages) break;
      if (page === maxPages && !probing) console.warn(`⚠️ kula: ${entry.name} stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    }
    return jobs;
  },
};
