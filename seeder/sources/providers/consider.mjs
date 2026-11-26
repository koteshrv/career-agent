// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Consider provider — VC "talent network" portfolio boards on getconsider.com
// (Founderful, Creandum, Balderton, Lightspeed, Notion Capital, …). The board
// is a JS app, but its data comes from a same-origin JSON endpoint we can hit
// directly (discovered via a headless capture of the board's network calls):
//
//   POST {board_origin}/api-boards/search-jobs
//   body: {"meta":{"size":N},"board":{"id":"<board_id>","isParent":true},
//          "query":{"promoteFeatured":true}}
//   -> { jobs: [ {title,url,applyUrl,companyName,locations[],timeStamp,remote} ], total }
//
// `url` is the clean destination ATS link (dedups with the ashby/greenhouse
// providers); `companyName` is the portfolio company. The board id is NOT the
// host (Founderful's is "wingman"), so set it explicitly in portals.yml:
//
//   - name: Founderful (portfolio)
//     provider: consider
//     consider_board: wingman
//     careers_url: https://jobs.founderful.com/jobs
//     enabled: true
//
// `consider_size` (default 500) caps how many newest/featured jobs are pulled in
// the single request. Boards larger than that are truncated (rare for VC boards).

// Consider's `timeStamp` arrives as epoch ms on some boards and an ISO string
// on others, so both shapes are handled. Non-positive values are treated as
// missing rather than as 1970 — a 0/negative stamp is a board bug, and dating
// the posting to the epoch would make it permanently stale to the age filter.
function toEpochMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Values below 1e12 are Unix seconds; at or above, already ms.
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
}

const ENDPOINT_PATH = '/api-boards/search-jobs';
const DEFAULT_SIZE = 30000; // the whole board, 500 per request (was 500, which cut the big portfolio boards short)
const PAGE_MAX = 500;

// SSRF guard. The POST target host is config-driven (built from the portals.yml
// careers_url), so pin it to a public HTTPS origin before fetching. Consider
// boards are always real registrable domains (jobs.founderful.com, …); reject
// non-HTTPS, IP-literal, and loopback/internal hosts so a malicious or
// misconfigured careers_url can't aim the POST at an internal target
// (127.0.0.1, 169.254.169.254 cloud-metadata, ::1, localhost, *.internal).
// Mirrors the hostname-pinning lever.mjs / weworkremotely.mjs already do; here
// the allowlist is structural (public domain) since the board host varies.
function resolveOrigin(entry) {
  let parsed;
  try {
    parsed = new URL(entry.careers_url || '');
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  let host = parsed.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1); // strip FQDN trailing dot
  if (host.startsWith('[') || host.includes(':')) return null;        // IPv6 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;              // IPv4 literal (incl. metadata/private)
  if (host === 'localhost' || host === 'localhost.localdomain') return null;
  if (host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (!host.includes('.')) return null;                              // single-label / non-public
  return parsed.origin;
}

function locationString(job) {
  if (Array.isArray(job.locations) && job.locations.length) {
    return job.locations.filter(l => typeof l === 'string').join(', ');
  }
  if (Array.isArray(job.normalizedLocations) && job.normalizedLocations.length) {
    return job.normalizedLocations.map(l => l?.label || l?.value).filter(Boolean).join(', ');
  }
  return job.remote ? 'Remote' : '';
}

/** @type {Provider} */
export default {
  id: 'consider',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return entry.consider_board && origin ? { url: origin + ENDPOINT_PATH } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`consider: ${entry.name} needs an https careers_url on a public host`);
    if (!entry.consider_board) throw new Error(`consider: ${entry.name} needs a 'consider_board' id in portals.yml`);
    const size = Number.isInteger(entry.consider_size) && entry.consider_size > 0 ? entry.consider_size : DEFAULT_SIZE;

    // Boards now enforce an anti-forgery handshake on the search endpoint
    // (bare POST → {"error":"INVALID_CSRF"}): load the board page like a
    // browser would, then replay its session cookie + embedded csrfToken.
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'application/json', accept: 'application/json', referer: origin + '/jobs' };
    const page = await ctx.fetchResponse(origin + '/jobs', { redirect: 'error' });
    const token = /"csrfToken":"([^"]+)"/.exec(await page.text())?.[1];
    const cookie = typeof page.headers?.getSetCookie === 'function'
      ? page.headers.getSetCookie().map((/** @type {string} */ c) => c.split(';')[0].trim()).filter(Boolean).join('; ')
      : '';
    if (token) headers['csrf-token'] = token;
    if (cookie) headers.cookie = cookie;

    // The endpoint caps one response at 500 jobs (larger `size` is rejected);
    // `meta.sequence` in each response is the cursor for the next page. Stop at
    // `consider_size` jobs, an empty page, or a missing cursor.
    const jobs = [];
    let sequence;
    while (jobs.length < size) {
      let json;
      try {
        json = await ctx.fetchJson(origin + ENDPOINT_PATH, {
          method: 'POST',
          timeoutMs: 60_000, // deep pages of a big board (Lightspeed: 1,500+ jobs) answer slower than the 10 s default
          // redirect:'error' so a 3xx from the (config-driven) board host can't be
          // followed to a private/metadata IP — the host guard above pins the first hop.
          redirect: 'error',
          headers,
          body: JSON.stringify({
            meta: { size: Math.min(size - jobs.length, PAGE_MAX), ...(sequence ? { sequence } : {}) },
            board: { id: String(entry.consider_board), isParent: true },
            query: { promoteFeatured: true },
          }),
        });
      } catch (err) {
        if (jobs.length === 0) throw err; // nothing collected: a real failure
        console.warn(`⚠️ consider: ${entry.name} stopped at ${jobs.length} jobs — ${err.message}`);
        break;
      }
      const batch = Array.isArray(json?.jobs) ? json.jobs : [];
      jobs.push(...batch);
      sequence = json?.meta?.sequence;
      if (batch.length === 0 || !sequence) break;
    }

    return jobs
      .map(j => {
        const rawUrl = j.url || j.applyUrl || '';
        if (!rawUrl) return null;
        // Normalize to an absolute URL so the dedup key matches what the
        // ashby/greenhouse providers emit (Consider returns absolute ATS links,
        // but resolve defensively in case a relative path ever appears).
        let url;
        try {
          url = new URL(rawUrl, origin).toString();
        } catch {
          return null;
        }
        return {
          title: j.title || '',
          url,
          company: j.companyName || entry.name,
          // The portfolio company. pull_listings overwrites `company` with the board name (closure is per board),
          // so the employer travels in its own field; scripts/freshness.py stores it as jobs.company.
          ...(j.companyName ? { employer: j.companyName } : {}),
          location: locationString(j),
          postedAt: toEpochMs(j.timeStamp),
        };
      })
      .filter(Boolean);
  },
};
