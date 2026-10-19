// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workline provider — the public candidate portal of any Workline HRMS tenant:
// `https://appNNNN.workline.hr/CPortal/GeneralOpening.aspx` (also linked as
// `/careers`), or the same app self-hosted on the employer's own domain.
//
// The page is an ASP.NET shell; its jQuery calls the PageMethod
//   POST <origin>/CPortal/generalopening.aspx/GetCurrentopening
//   { "JDFileName": "", "OrgCode": "", "KeyName": "" }      (all empty = no filter)
// and gets `{ d: { obj1: "<JSON array of postings>", obj2: "<filter metadata>" } }`
// — the whole board in one response, no paging. Each posting links to
// `<origin>/CandidatePortal/<TrackToken>/<SearchKeyWord>` (that is how the
// page's own script builds the href).
//
// *.workline.hr is auto-detected. A self-hosted tenant (L&T Finance on
// myltfs.ltfs.com) needs an explicit `provider: "workline"` — an unbranded
// host is never claimed by detect().

import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]*\.workline\.hr$/;
const LIST_PATH = '/CPortal/generalopening.aspx/GetCurrentopening';
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/**
 * `https://<host>` from careers_url, or null. Only https and a default port are
 * ever requested; any host is fine when the entry names this provider itself.
 * @param {any} entry
 */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (TENANT_RE.test(host) || entry?.provider === 'workline') return `https://${host}`;
    return null;
  } catch {
    return null;
  }
}

/** `07-Oct-2026` -> epoch ms (UTC midnight); anything else -> undefined. */
export function parsePublishDate(value) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(value ?? '').trim());
  const month = m ? MONTHS[m[2].toLowerCase()] : undefined;
  if (month === undefined) return undefined;
  const ms = Date.UTC(Number(m[3]), month, Number(m[1]));
  return Number.isNaN(ms) ? undefined : ms;
}

// "Corporate Office, Mumbai, Maharashtra, India": the site name first, then
// the geography, each part once.
function formatLocation(row) {
  const seen = new Set();
  const parts = [];
  for (const p of [row.LOCATIONNAME, row.City_Name, row.State_Name, row.Country_Name]) {
    const s = typeof p === 'string' ? p.trim() : '';
    if (s && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); parts.push(s); }
  }
  return parts.join(', ');
}

/**
 * Normalize the GetCurrentopening response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin
 * @returns {import('./_types.js').Job[]}
 */
export function parseWorklineResponse(json, company, origin) {
  if (json == null) return [];
  const d = json.d;
  if (d == null || typeof d !== 'object') {
    if (typeof json === 'object' && Object.keys(json).length === 0) return [];
    throw new Error(`workline: expected { d: { obj1 } }, got keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  let rows = d.obj1;
  if (typeof rows === 'string' && rows.trim()) {
    try { rows = JSON.parse(rows); } catch { throw new Error('workline: d.obj1 is not valid JSON'); }
  }
  if (rows == null || rows === '') return [];
  if (!Array.isArray(rows)) throw new Error(`workline: expected d.obj1 to be an array, got ${typeof rows}`);

  const jobs = [];
  const seen = new Set();
  for (const row of rows) {
    const name = typeof row?.Position_Name === 'string' ? row.Position_Name.trim() : '';
    const extra = typeof row?.ExternalJobName === 'string' ? row.ExternalJobName.trim() : '';
    if (!name || !row.TrackToken || !row.SearchKeyWord) continue;
    const token = safeEncodeURIComponent(row.TrackToken);
    const slug = safeEncodeURIComponent(row.SearchKeyWord);
    if (!token || !slug) continue;
    const url = `${origin}/CandidatePortal/${token}/${slug}`;
    if (seen.has(url)) continue;
    seen.add(url);
    jobs.push({
      // the page shows "<position> - <external name>" when the latter is set
      title: extra ? `${name} - ${extra}` : name,
      url,
      company,
      location: formatLocation(row),
      postedAt: parsePublishDate(row.PublishDate),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'workline',
  // One response holds the whole board: what it returns is complete.
  complete: true,

  detect(entry) {
    const origin = resolveOrigin({ ...entry, provider: undefined });
    return origin ? { url: `${origin}${LIST_PATH}` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`workline: cannot derive the portal for ${entry?.name} — careers_url must be https://appNNNN.workline.hr/... (or set provider: "workline" for a self-hosted portal)`);

    const json = await fetchJsonWithRetry(ctx, `${origin}${LIST_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        accept: 'application/json',
        origin,
        referer: `${origin}/CPortal/GeneralOpening.aspx`,
      },
      body: JSON.stringify({ JDFileName: '', OrgCode: '', KeyName: '' }),
      redirect: 'error',
      timeoutMs: 30_000,
    });
    // ponytail: no paging — the PageMethod has no page parameter and returns the whole board.
    return parseWorklineResponse(json, entry.name || origin, origin);
  },
};
