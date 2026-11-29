// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// TalentRecruit provider — the public career page of a TalentRecruit tenant,
// `https://<shortname>.talentrecruit.com/career-page` (an Angular shell that
// frames `appcareer.talentrecruit.com/career-page/?sortName=<shortname>`).
//
// What the page itself calls (read from its bundle and watched in a browser):
//   GET https://app.api.talentrecruit.com/api/v1/career/template/job/list?limit=<n>&offset=<row>
//       header  shortname: https://<shortname>.talentrecruit.com      (limit must be >= 10)
// -> { text, iv, key }: a NaCl box (tweetnacl `box`). The page opens it with
//    box.open(text, nonce = key, theirPublicKey = iv, ourSecretKey) where the
//    secret key is a constant in the page's public bundle; inside is
//    { error, data: { data: { noOfTotalRecords: { count }, data: [rows] } } }.
// A row carries jobid (an opaque token), code, title, joblocation/city,
// publishedtime/createdtime and the full JD HTML (description,
// qualificationcriteria, additionalinformation), so the list needs no detail
// call. (The apply page's own detail call, career/template/jobinfo?jobid=, is
// boxed the same way; sources/detail/talentrecruit.mjs finds a long JD by
// walking this list instead, since it only has the code.)
//
// A row's jobid is a fresh AES token on every response (random salt, server
// key), so it cannot be a posting's address. A row's `code` is the tenant's
// unique job code; a posting's URL is the tenant career page with that code as
// a query parameter (`?jobcode=`, which the page ignores): stable, unique, and
// opens the board (the apply page itself needs a current token). Not a
// fragment: fetcher/fingerprint.py drops a fragment without a "/".
//
// `<shortname>.talentrecruit.com` URLs are auto-detected; a careers page on the
// employer's own domain needs `provider: "talentrecruit"` and
// `talentrecruit: { shortname }`.

import nacl from 'tweetnacl';
import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

export const API = 'https://app.api.talentrecruit.com/api/v1/career';
const CAREER_APP = 'https://appcareer.talentrecruit.com';
const SHORTNAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// TalentRecruit's own hosts, never a tenant.
const NOT_TENANTS = new Set(['www', 'app', 'appcareer', 'static', 'webmail', 'career', 'careers', 'jobsearch']);
const PAGE_SIZE = 50;
const INTER_PAGE_DELAY_MS = 300;
const DEFAULT_MAX_PAGES = 40;
const MAX_PAGES_CAP = 200;

// The secret key in the career app's bundle (`Kd`, appcareer main.*.js) as of
// 2026-10-19. Tried first so a run does not download the 5 MB bundle; when it
// stops opening responses the key is re-read from the live bundle (loadBundleKeys).
const KNOWN_SECRET_KEY = Uint8Array.from([98, 89, 42, 106, 113, 112, 94, 50, 73, 100, 114, 53, 108, 83, 52, 52, 87, 73, 89, 98, 75, 56, 121, 90, 57, 86, 68, 86, 94, 68, 85, 113]);
let secretKey = KNOWN_SECRET_KEY;
let bundleKeysLoaded = false;

/** @param {any} entry @returns {string | null} the tenant shortname */
export function resolveShortname(entry) {
  const explicit = entry?.talentrecruit?.shortname;
  if (typeof explicit === 'string') return SHORTNAME_RE.test(explicit.toLowerCase()) ? explicit.toLowerCase() : null;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (host === 'appcareer.talentrecruit.com') {
      const s = (u.searchParams.get('sortName') ?? '').toLowerCase();
      return SHORTNAME_RE.test(s) ? s : null;
    }
    const m = /^([a-z0-9][a-z0-9-]*)\.talentrecruit\.com$/.exec(host);
    return m && !NOT_TENANTS.has(m[1]) && SHORTNAME_RE.test(m[1]) ? m[1] : null;
  } catch {
    return null;
  }
}

export const tenantOrigin = shortname => `https://${shortname}.talentrecruit.com`;
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
export const apiHeaders = shortname => ({ shortname: tenantOrigin(shortname), accept: 'application/json, text/plain, */*', 'user-agent': BROWSER_UA });

const b64 = s => (typeof s === 'string' && s ? Uint8Array.from(Buffer.from(s, 'base64')) : null);

/**
 * Open one boxed response with `key`, as the page does. Null when it is not a
 * box or the key does not open it. Exported for tests.
 * @param {any} json
 * @param {Uint8Array} [key]
 */
export function openBox(json, key = secretKey) {
  const text = b64(json?.text), nonce = b64(json?.key), theirPublic = b64(json?.iv);
  if (!text || nonce?.length !== nacl.box.nonceLength || theirPublic?.length !== nacl.box.publicKeyLength) return null;
  const plain = nacl.box.open(text, nonce, theirPublic, key);
  if (!plain) return null;
  try { return JSON.parse(Buffer.from(plain).toString('utf8')); } catch { return null; }
}

/**
 * Every 32-byte integer array literal in a bundle: the page's key is one of
 * them (`new Uint8Array([..])` or `secretKey:[..]`, depending on the build).
 * Exported for tests.
 * @param {string} js
 */
export function keyCandidates(js) {
  const out = [];
  for (const m of String(js).matchAll(/\[\s*(\d{1,3}(?:\s*,\s*\d{1,3}){31})\s*\]/g)) {
    const bytes = m[1].split(',').map(Number);
    if (bytes.every(b => b <= 255)) out.push(Uint8Array.from(bytes));
  }
  return out;
}

// Re-read the key the way the page gets it: the career app's index names its
// main bundle, the bundle holds the key. Once per process.
async function loadBundleKeys(ctx) {
  if (bundleKeysLoaded) return [];
  bundleKeysLoaded = true;
  const html = await fetchTextWithRetry(ctx, `${CAREER_APP}/`, { headers: { accept: 'text/html', 'user-agent': BROWSER_UA }, redirect: 'error' }, { retries: 1 });
  const main = /\bsrc="(main\.[a-f0-9]+\.js)"/.exec(html)?.[1];
  if (!main) throw new Error('talentrecruit: the career app index names no main bundle');
  const js = await fetchTextWithRetry(ctx, `${CAREER_APP}/${main}`, { headers: { 'user-agent': BROWSER_UA }, redirect: 'error', timeoutMs: 60_000 }, { retries: 1 });
  return keyCandidates(js);
}

/** Open a boxed response; on a miss, refresh the key from the bundle once and retry. */
export async function decrypt(json, ctx) {
  const opened = openBox(json);
  if (opened) return opened;
  if (!json || typeof json.text !== 'string') throw new Error(`talentrecruit: expected a boxed { text, iv, key } response, got ${json === null ? 'null' : Array.isArray(json) ? 'an array' : `keys [${Object.keys(Object(json)).join(', ')}]`}`);
  for (const k of await loadBundleKeys(ctx)) {
    const r = openBox(json, k);
    if (r) { secretKey = k; return r; }
  }
  throw new Error('talentrecruit: no key in the career app bundle opens the response');
}

/** Test hook: forget a key learned from the bundle. */
export function resetKeyCache() { secretKey = KNOWN_SECRET_KEY; bundleKeysLoaded = false; }

const toEpochMs = v => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isNaN(t) ? undefined : t; };

/** A posting's stable address: the career page plus the job code; null when the code cannot be encoded. */
export function jobUrl(shortname, code) {
  const c = safeEncodeURIComponent(code);
  return c ? `${tenantOrigin(shortname)}/career-page?jobcode=${c}` : null;
}

/**
 * Normalize one decrypted list page. Exported for tests.
 * @param {any} payload
 * @param {string} company
 * @param {string} shortname
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseTalentRecruitPage(payload, company, shortname) {
  if (payload?.error) throw new Error(`talentrecruit: ${payload.message || 'API error'}`);
  const inner = payload?.data?.data;
  if (inner == null) return { jobs: [], total: 0, rows: 0 };
  const rows = inner.data;
  const total = typeof inner.noOfTotalRecords?.count === 'number' ? inner.noOfTotalRecords.count : null;
  if (rows == null) return { jobs: [], total, rows: 0 };
  if (!Array.isArray(rows)) throw new Error(`talentrecruit: expected data.data.data to be an array, got ${typeof rows}`);

  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    const code = row?.code == null ? '' : String(row.code).trim();
    const url = code.length <= 64 ? jobUrl(shortname, code) : null;
    if (!title || !url) continue;
    const location = [row.joblocation, row.city].find(v => typeof v === 'string' && v.trim());
    jobs.push({
      title,
      url,
      company,
      location: location ? location.trim() : '',
      postedAt: toEpochMs(row.publishedtime) ?? toEpochMs(row.createdtime),
      description: htmlToText([row.description, row.qualificationcriteria, row.additionalinformation]
        .filter(v => typeof v === 'string' && v.trim()).join('<p></p>')),
    });
  }
  return { jobs, total, rows: rows.length };
}

const listUrl = offset => `${API}/template/job/list?limit=${PAGE_SIZE}&offset=${offset}`;

/** @type {Provider} */
export default {
  id: 'talentrecruit',

  detect(entry) {
    const s = resolveShortname({ careers_url: entry?.careers_url });
    return s ? { url: listUrl(0) } : null;
  },

  async fetch(entry, ctx) {
    const shortname = resolveShortname(entry);
    if (!shortname) throw new Error(`talentrecruit: no tenant for ${entry?.name} — careers_url must be https://<shortname>.talentrecruit.com/..., or set talentrecruit.shortname`);
    const v = entry?.max_pages;
    const ctxMax = Number(ctx?.maxPages);
    const pagesToFetch = Math.min(Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES, ctxMax > 0 ? ctxMax : Infinity);
    const company = entry.name || shortname;
    const jobs = [];
    const seen = new Set();
    let total = null;
    let finished = false; // the board ran out, or a page failed: not the ceiling

    // ponytail: one tenant, sequential pages with a pause; 429 is honoured by fetchJsonWithRetry.
    for (let page = 0; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let parsed;
      try {
        const boxed = await fetchJsonWithRetry(ctx, listUrl(page * PAGE_SIZE), { headers: apiHeaders(shortname), redirect: 'error' });
        parsed = parseTalentRecruitPage(await decrypt(boxed, ctx), company, shortname);
      } catch (err) {
        if (page === 0 || ctx?.maxPages) throw err;
        console.warn(`⚠️ talentrecruit: ${entry.name} stopped at page ${page + 1} (${err?.message}); keeping ${jobs.length} jobs`);
        finished = true;
        break;
      }
      total = parsed.total ?? total;
      let fresh = 0;
      for (const j of parsed.jobs) if (!seen.has(j.url)) { seen.add(j.url); jobs.push(j); fresh++; }
      if (parsed.rows < PAGE_SIZE || fresh === 0 || (total !== null && (page + 1) * PAGE_SIZE >= total)) { finished = true; break; }
    }
    if (!finished && !ctx?.maxPages) {
      console.warn(`⚠️ talentrecruit: ${entry.name} has ${total} postings but max_pages stopped the walk at ${jobs.length} — raise max_pages on this entry`);
    }
    if (total !== null) Object.assign(jobs, { total_reported: total });
    return jobs;
  },
};
