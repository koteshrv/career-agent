// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// TurboHire provider — the public career page of any TurboHire tenant
// (https://<tenant>.turbohire.co). One module for every tenant: the subdomain
// and the org GUID are both read from `entry.careers_url`, in either form the
// site links to:
//   https://<tenant>.turbohire.co/dashboardv2?orgId=<guid>&type=0
//   https://<tenant>.turbohire.co/careerpage/<guid>
//
// Flow (what the page itself does for a logged-out visitor): GET an anonymous
// bearer from /api/token/noauth (it answers 403 unless the tenant site is the
// Referer), then one POST to careerpagev2/filteredjobs with every filter empty.
//
// `pageType=0` is the PUBLIC career page and is hard-coded. Other values are
// the tenant's internal and referral boards; they must never be requested.
//
// Rows also carry the recruiter's name and email — the parser copies only the
// fields below, so those never leave this module.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_BASE = 'https://api.turbohire.co/api';
const TOKEN_URL = `${API_BASE}/token/noauth`;
const TENANT_RE = /^([a-z0-9][a-z0-9-]*)\.turbohire\.co$/;
const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NOT_TENANTS = new Set(['api', 'www', 'app']);
const LIST_TIMEOUT_MS = 30_000; // one response carries every posting with its full HTML description

// The body the page sends with no filter chosen.
const NO_FILTER = { Value: null, FilterType: 0 };
const LIST_BODY = JSON.stringify({
  SortByV2: { Key: 'PostedDate', Order: 2 },
  BunitIds: NO_FILTER,
  Experience: NO_FILTER,
  JobTypes: NO_FILTER,
  JobTypeV2: NO_FILTER,
  Locations: NO_FILTER,
  CreatedDate: NO_FILTER,
  Compensation: NO_FILTER,
  Skills: NO_FILTER,
  Keyword: '',
  ClientIds: NO_FILTER,
  Department: '',
  CustomFields: {},
});

/**
 * Tenant subdomain + org GUID from a career page URL, or null.
 * @param {unknown} careersUrl
 * @returns {{ tenant: string, orgId: string } | null}
 */
export function parseTenant(careersUrl) {
  if (typeof careersUrl !== 'string') return null;
  let u;
  try { u = new URL(careersUrl); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const tenant = TENANT_RE.exec(u.hostname)?.[1];
  if (!tenant || NOT_TENANTS.has(tenant)) return null;
  const fromQuery = u.searchParams.get('orgId') ?? '';
  const orgId = (GUID_RE.exec(fromQuery) ?? GUID_RE.exec(u.pathname))?.[0];
  return orgId ? { tenant, orgId: orgId.toLowerCase() } : null;
}

function listUrl(orgId) {
  return `${API_BASE}/careerpagev2/filteredjobs?orgId=${orgId}&pageType=0`;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

// `Location` is a JSON-encoded string of [{ Address }]; tolerate a real array.
function formatLocation(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch { return ''; }
  }
  if (!Array.isArray(list)) return '';
  return list.map(l => (typeof l?.Address === 'string' ? l.Address.trim() : '')).filter(Boolean).join(' | ');
}

// `JobIdObfuscated` arrives already percent-encoded. Decode-then-encode gives
// one canonical segment either way and never double-encodes.
function urlSegment(token) {
  if (typeof token !== 'string' || !token) return null;
  let raw = token;
  try { raw = decodeURIComponent(token); } catch { /* keep the raw token */ }
  return safeEncodeURIComponent(raw);
}

/**
 * Normalize the listing response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} tenant
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseTurbohireResponse(json, company, tenant) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  const total = typeof json.Total === 'number' ? json.Total : null;
  if (json.Result == null) {
    if (typeof json === 'object' && (Object.keys(json).length === 0 || 'Total' in json)) return { jobs: [], total, rows: 0 };
    throw new Error(`turbohire: expected { Total, Result }, got keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  if (!Array.isArray(json.Result)) throw new Error(`turbohire: expected Result to be an array, got ${typeof json.Result}`);

  const jobs = [];
  for (const row of json.Result) {
    const title = typeof row?.JobTitle === 'string' ? row.JobTitle.trim() : '';
    const seg = urlSegment(row?.JobIdObfuscated);
    if (!title || seg === null) continue;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `https://${tenant}.turbohire.co/job/publicjobs/${seg}`,
      company,
      location: formatLocation(row.Location),
      postedAt: toEpochMs(row.PublishedDate),
    };
    const description = htmlToText(row.JobDescV2);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total, rows: json.Result.length };
}

/** @type {Provider} */
export default {
  id: 'turbohire',

  detect(entry) {
    const t = parseTenant(entry?.careers_url);
    return t ? { url: listUrl(t.orgId) } : null;
  },

  async fetch(entry, ctx) {
    const t = parseTenant(entry?.careers_url);
    if (!t) throw new Error('turbohire: careers_url must be https://<tenant>.turbohire.co/... with the org GUID (?orgId=<guid> or /careerpage/<guid>)');
    const site = `https://${t.tenant}.turbohire.co`;

    const auth = await fetchJsonWithRetry(ctx, TOKEN_URL, {
      headers: { accept: 'application/json', origin: site, referer: `${site}/` },
      redirect: 'error',
    });
    const token = auth?.access_token;
    if (typeof token !== 'string' || !token) throw new Error('turbohire: token/noauth returned no access_token');

    const json = await fetchJsonWithRetry(ctx, listUrl(t.orgId), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        origin: site,
        referer: `${site}/`,
      },
      body: LIST_BODY,
      redirect: 'error',
      timeoutMs: LIST_TIMEOUT_MS,
    });

    const parsed = parseTurbohireResponse(json, entry.name || t.tenant, t.tenant);
    // ponytail: no pagination — the endpoint takes no page/skip parameter and
    // returned the whole board in one response on every tenant checked (36 of
    // 36 on the largest). If a tenant ever reports more than it returns, this
    // says so; add paging then, from what that tenant's page actually sends.
    if (parsed.total !== null && parsed.total > parsed.rows) {
      console.warn(`⚠️ turbohire: ${t.tenant} reports ${parsed.total} jobs but returned ${parsed.rows} — the listing may paginate for this tenant`);
    }
    return parsed.jobs;
  },
};
