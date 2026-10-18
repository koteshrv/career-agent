// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Feishu Jobs (飞书招聘, internal codename "ATSX"/"atsx-throne") careers
// provider — hits the public `/api/v1/search/job/posts` JSON endpoint that
// every tenant's own careers-site frontend calls. No login, no CSRF token,
// no signature. Verified 2026-08 by capturing live tenant sites:
//   POST /api/v1/search/job/posts
//   { "limit": N, "offset": N, "keyword": "AI" }
//
// Two tenants confirmed live: ByteDance's own site (jobs.bytedance.com) and
// a third-party tenant on the platform's shared domain (MiniMax, at
// vrfi1sk8a0.jobs.feishu.cn) — same API shape, same response schema. Any
// other company running its careers site on Feishu Jobs should work with
// the same provider; only the `careers_url` host changes per portals.yml entry.
//
// Quirks (both verified live):
//   - ByteDance's own domain (jobs.bytedance.com) runs a lightweight
//     UA-sniffing WAF rule: a macOS Chrome UA string passes (200), a Windows
//     Chrome UA on the *same* endpoint gets rejected (405) — no cookie, no
//     token involved, purely UA-string pattern matching. The third-party
//     tenant subdomain (*.jobs.feishu.cn) has no such rule. This provider
//     always sends a macOS Chrome UA + a same-origin Referer to satisfy the
//     strictest case; it is a no-op on tenants without the rule.
//   - The list payload already carries full `description` + `requirement`
//     text — no per-job detail request needed (same idiom as
//     alibaba/tencent/meituan).
//   - Detail routes differ by host class: ByteDance uses
//     `/experienced/position/{id}/detail`, while shared Feishu tenants use
//     `/index/position/{id}/detail`. Both routes cold-load the selected job and
//     expose its application control; the SPA root's `?position_id=` query does
//     not reliably select the posting.
//
// portals.yml entry example:
//   - name: 字节跳动
//     careers_url: https://jobs.bytedance.com
//     keywords: ["AI", "大模型", "Agent"]
//     max_pages: 200               # optional safety bound; pageSize 100
//
//   - name: MiniMax
//     careers_url: https://vrfi1sk8a0.jobs.feishu.cn
//     keywords: ["AI", "大模型"]
//     max_pages: 5

import { MACOS_BROWSER_LIKE_USER_AGENT } from './_http.mjs';
import { report, sliceCrawl, slicingConfig } from './_slicing.mjs';

const PAGE_SIZE = 100;
const DEFAULT_KEYWORDS = [''];  // empty keyword = the whole board, no topical bias
const DEFAULT_MAX_PAGES = 200;
// Every request after the first pays it — across pages and keyword switches
// (same idiom as avature/workday/alibaba).
const INTER_PAGE_DELAY_MS = 300;
// The search serves offsets below 10,000 only, and `count` saturates there
// too (jobs.bytedance.com, live 2026-10: count 10000, offset 10000 empty, one
// category alone counts 2,703). A query at the window is sliced by the
// tenant's own filter lists (job categories, then cities), fetched once from
// GET /api/v1/config/job/filters/2; the search takes them as
// job_category_id_list / location_code_list.
const SLICING = slicingConfig('feishu-jobs');
export const FEISHU_WINDOW = SLICING.cap;
// Sent unconditionally: a no-op on tenants without ByteDance's own domain's
// UA-sniffing rule, required on jobs.bytedance.com itself (see header).
// NOT the shared Windows BROWSER_LIKE_USER_AGENT from _http.mjs — that one is a
// Windows Chrome UA, and jobs.bytedance.com's rule rejects it (405, verified
// live) while accepting the shared macOS variant. The distinction is
// load-bearing, not cosmetic.

/**
 * Keep host validation shared by detect() and fetch(): an explicit provider
 * selection bypasses detect(), so fetch() must enforce the same SSRF boundary.
 * @param {unknown} value
 * @returns {string|null}
 */
function resolveFeishuOrigin(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const isByteDanceOwn = url.hostname === 'jobs.bytedance.com';
  const isSharedTenant = url.hostname.endsWith('.jobs.feishu.cn');
  return isByteDanceOwn || isSharedTenant ? url.origin : null;
}

/**
 * @param {any} json
 * @param {string} companyName
 * @param {string} origin
 * @returns {{ jobs: import('./_types.js').Job[], total: number }}
 */
export function parseFeishuJobsResponse(json, companyName, origin) {
  const list = json?.data?.job_post_list;
  const total = Number(json?.data?.count) || 0;
  if (!Array.isArray(list)) return { jobs: [], total };

  const jobs = [];
  for (const p of list) {
    const title = p?.title;
    const id = p?.id;
    if (!title || id == null) continue;
    // English city names ("Shenzhen", "Singapore"), so the seeder can place the
    // posting in a country (JD tiers); the Chinese name only when none is given.
    const cities = Array.isArray(p.city_list)
      ? p.city_list.map((c) => c?.en_name || c?.i18n_name || c?.name).filter(Boolean).join('/')
      : '';
    const category = p?.job_category?.name || '';
    const recruitType = p?.recruit_type?.name || '';
    jobs.push({
      title,
      url: origin === 'https://jobs.bytedance.com'
        ? `${origin}/experienced/position/${encodeURIComponent(id)}/detail`
        : `${origin}/index/position/${encodeURIComponent(id)}/detail`,
      company: companyName,
      location: cities,
      description: [
        category && `类别: ${category}`,
        recruitType && `类型: ${recruitType}`,
        p.description,
        p.requirement,
      ].filter(Boolean).join('\n').slice(0, 4000),
      postedAt: Number.isFinite(p.publish_time) ? p.publish_time : undefined,
    });
  }
  return { jobs, total };
}

/**
 * Slicing facets from the tenant's filter config (no counts: each value is probed).
 * @returns {import('./_slicing.mjs').Facet[]}
 */
export function feishuFacets(json) {
  const d = json?.data || {};
  const ids = (list, k) => (Array.isArray(list) ? list : []).map((v) => v?.[k]).filter((v) => typeof v === 'string' && v)
    .map((id) => ({ id }));
  return [
    { dim: 'job_category_id_list', values: ids(d.job_type_list, 'id'), exclusive: true },
    { dim: 'location_code_list', values: ids(d.city_list, 'code'), exclusive: false },
  ];
}

/** @type {Provider} */
export default {
  id: 'feishu-jobs',

  detect(entry) {
    const origin = resolveFeishuOrigin(entry.careers_url);
    return origin ? { url: origin } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveFeishuOrigin(entry.careers_url);
    if (!origin) {
      throw new Error('feishu-jobs: careers_url must use HTTPS on jobs.bytedance.com or a *.jobs.feishu.cn tenant');
    }
    const api = `${origin}/api/v1/search/job/posts`;

    const keywords = Array.isArray(entry.keywords) && entry.keywords.length
      ? entry.keywords
      : DEFAULT_KEYWORDS;
    const entryLimit = Number(entry.max_pages);
    const probeLimit = Number(ctx?.maxPages);
    const entryMaxPages = Number.isSafeInteger(entryLimit) && entryLimit > 0
      ? entryLimit
      : DEFAULT_MAX_PAGES;
    const probeMaxPages = Number.isSafeInteger(probeLimit) && probeLimit > 0
      ? probeLimit
      : Infinity;
    const maxPages = Math.min(entryMaxPages, probeMaxPages);

    const sleep = (ms) => (typeof ctx?.sleep === 'function' ? ctx.sleep(ms) : new Promise((r) => setTimeout(r, ms)));
    const headers = {
      'content-type': 'application/json',
      'accept': 'application/json',
      'user-agent': MACOS_BROWSER_LIKE_USER_AGENT,
      'referer': `${origin}/`,
    };
    const companyName = entry.name || origin;
    let paced = false;
    const pace = async () => { if (paced) await sleep(INTER_PAGE_DELAY_MS); paced = true; };

    const request = async (keyword, filters, offset) => {
      await pace();
      const body = { limit: PAGE_SIZE, offset, ...(keyword ? { keyword } : {}) };
      for (const [k, v] of Object.entries(filters)) body[k] = [v];
      const json = /** @type {any} */ (await ctx.fetchJson(api, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' }));
      if (json?.code !== 0) throw new Error(`API error: code=${json?.code}`);
      return json;
    };

    /** @type {Promise<import('./_slicing.mjs').Facet[]>|null} */
    let facetsOnce = null;
    const facets = () => (facetsOnce ??= (async () => {
      await pace();
      try {
        return feishuFacets(await ctx.fetchJson(`${origin}/api/v1/config/job/filters/2`, { headers, redirect: 'error' }));
      } catch (err) {
        console.error(`  ⚠ feishu-jobs: ${companyName} filter config unavailable (${err.message}) — cannot slice past ${FEISHU_WINDOW}`);
        return [];
      }
    })());

    /** One query to its end (or the window), from its fetched first page. */
    const pullQuery = async (keyword, filters, first) => {
      const out = parseFeishuJobsResponse(first, companyName, origin).jobs;
      const total = Number(first?.data?.count) || 0;
      const pages = Math.min(Math.ceil(Math.min(total, FEISHU_WINDOW) / PAGE_SIZE), maxPages);
      let truncated = total >= FEISHU_WINDOW || pages * PAGE_SIZE < total;
      for (let page = 2; page <= pages; page++) {
        let json;
        try {
          json = await request(keyword, filters, (page - 1) * PAGE_SIZE);
        } catch (err) {
          console.error(`  ⚠ feishu-jobs: ${JSON.stringify(filters)} page ${page} failed (${err.message}) — keeping the ${out.length} jobs collected so far`);
          truncated = true;
          break;
        }
        const list = Array.isArray(json?.data?.job_post_list) ? json.data.job_post_list : [];
        if (list.length === 0) break;
        out.push(...parseFeishuJobsResponse(json, companyName, origin).jobs);
      }
      if (truncated && probeMaxPages > entryMaxPages) {
        console.error(`  ⚠ feishu-jobs: ${companyName} truncated at max_pages=${maxPages} of ${total} postings — raise max_pages for complete coverage`);
      }
      return report(out, { total, truncated });
    };

    /** @type {Map<string, import('./_types.js').Job>} */
    const seen = new Map();
    let reported = 0;
    let truncated = false;
    let slices = 0;
    for (const keyword of keywords) {
      const jobs = probeMaxPages !== Infinity
        ? await pullQuery(keyword, {}, await request(keyword, {}, 0))
        : await sliceCrawl({
          name: `feishu-jobs: ${companyName}`,
          cap: FEISHU_WINDOW,
          order: SLICING.order,
          probe: async (filters) => {
            const json = await request(keyword, filters, 0);
            const total = Number(json?.data?.count) || 0;
            return { total, facets: total >= FEISHU_WINDOW ? await facets() : [], json };
          },
          fetchAll: (filters, probed) => pullQuery(keyword, filters, probed.json),
        });
      for (const job of jobs) if (!seen.has(job.url)) seen.set(job.url, job);
      reported += /** @type {any} */ (jobs).total_reported ?? 0;
      truncated ||= Boolean(/** @type {any} */ (jobs).truncated);
      slices += /** @type {any} */ (jobs).slices ?? 1;
    }
    // Several keywords overlap, so their totals only bound the board from above.
    return report([...seen.values()], { total: keywords.length === 1 ? reported : null, truncated, slices });
  },
};
