// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// MyNextHire provider — the public careers API behind every
// `https://<tenant>.mynexthire.com` board (POST, no auth, one response holds
// every open requisition with its full JD, so there is nothing to paginate).
//
// The tenant comes from `mynexthire: { tenant: "acme" }`, or from a
// `careers_url` on `<tenant>.mynexthire.com`. A branded careers page
// (careers.example.com) is not detectable, so such an entry needs an explicit
// `provider: mynexthire` plus the tenant key.
//
// Job URLs are built the way the board's own JS builds them
// (encoder.js `getEncodedJobboardLink`): the tenant's configured "jd" page URL
// + `?src%3Dcareers%26p%3D` + base64(JSON query context). The page URL is read
// from the tenant config, one extra request per pull.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';

const PROVIDER_ID = 'mynexthire';
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.mynexthire\.com$/;
const LIST_BODY = JSON.stringify({ source: 'careers', code: '', filterByBuId: -1 });
// Swiggy's list is ~400 KB (79 rows, each with the full JD).
const LIST_TIMEOUT_MS = 30_000;

/** @param {any} entry @returns {string | null} */
function resolveTenant(entry) {
  const explicit = entry?.mynexthire?.tenant;
  if (typeof explicit === 'string' && TENANT_RE.test(explicit.trim().toLowerCase())) return explicit.trim().toLowerCase();
  if (typeof entry?.careers_url !== 'string') return null;
  let parsed;
  try { parsed = new URL(entry.careers_url); } catch { return null; }
  if (parsed.protocol !== 'https:') return null;
  const tenant = HOST_RE.exec(parsed.hostname)?.[1];
  return tenant && tenant !== 'www' ? tenant : null;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * The tenant's public JD page URL from its board config; the board's own
 * default when none (or a placeholder / non-https value) is configured.
 * Exported for tests.
 * @param {any} config
 * @param {string} tenant
 * @returns {string}
 */
export function resolveJdBaseUrl(config, tenant) {
  const fallback = `https://${tenant}.mynexthire.com/employer/jobs`;
  const pages = config?.tenantPreferencesMap?.career_page_url?.url;
  const url = Array.isArray(pages) ? pages.find(p => p?.pageType === 'jd')?.url : null;
  if (typeof url !== 'string') return fallback;
  try {
    return new URL(url).protocol === 'https:' ? url.trim() : fallback;
  } catch {
    return fallback;
  }
}

function formatLocation(row) {
  if (typeof row?.location === 'string' && row.location.trim()) return row.location.trim();
  if (!Array.isArray(row?.locationList)) return '';
  return row.locationList.map(l => (typeof l?.office === 'string' ? l.office.trim() : '')).filter(Boolean).join(' | ');
}

/**
 * Normalize the requisition list. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} jdBaseUrl
 * @returns {import('./_types.js').Job[]}
 */
export function parseMynexthireResponse(json, company, jdBaseUrl) {
  if (json == null) return [];
  if (typeof json !== 'object' || Array.isArray(json)) throw new Error(`${PROVIDER_ID}: expected an object with reqDetailsBOList, got ${Array.isArray(json) ? 'array' : typeof json}`);
  const rows = json.reqDetailsBOList;
  if (rows == null) {
    if ('reqDetailsBOList' in json || Object.keys(json).length === 0) return [];
    throw new Error(`${PROVIDER_ID}: expected reqDetailsBOList, got keys [${Object.keys(json).join(', ')}]`);
  }
  if (!Array.isArray(rows)) throw new Error(`${PROVIDER_ID}: reqDetailsBOList is ${typeof rows}, not an array`);

  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.reqTitle === 'string' ? row.reqTitle.trim() : '';
    if (!title || !Number.isSafeInteger(row.reqId)) continue;
    const context = {
      pageType: 'jd',
      cvSource: 'careers',
      reqId: row.reqId,
      requester: { id: '', code: '', name: '' },
      page: 'careers',
      bufilter: -1,
      customFields: {},
    };
    const job = {
      title,
      url: `${jdBaseUrl}?src%3Dcareers%26p%3D${Buffer.from(JSON.stringify(context)).toString('base64')}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.approvedOn),
    };
    const description = htmlToText(row.jdDisplay);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: PROVIDER_ID,

  detect(entry) {
    const tenant = resolveTenant(entry?.provider === PROVIDER_ID ? entry : { careers_url: entry?.careers_url });
    return tenant ? { url: `https://${tenant}.mynexthire.com/employer/careers/reqlist/get` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`${PROVIDER_ID}: set mynexthire.tenant (the <tenant>.mynexthire.com subdomain) on this entry`);
    const base = `https://${tenant}.mynexthire.com/employer`;

    // No catch on either request: a job URL built on a guessed page URL would
    // change the dedup key between runs, so a failed config read fails the pull.
    const [config, list] = await Promise.all([
      fetchJsonWithRetry(ctx, `${base}/jobboard/details_by_shortname/get/${tenant}/`, {
        headers: { accept: 'application/json' },
        redirect: 'error',
      }),
      fetchJsonWithRetry(ctx, `${base}/careers/reqlist/get`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: LIST_BODY,
        redirect: 'error',
        timeoutMs: LIST_TIMEOUT_MS,
      }),
    ]);

    return parseMynexthireResponse(list, entry.name || tenant, resolveJdBaseUrl(config, tenant));
  },
};
