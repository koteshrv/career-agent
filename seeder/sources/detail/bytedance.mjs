// ByteDance (jobs.bytedance.com/experienced/position/<id>/detail) is a React shell. Its
// job page GETs /api/v1/job/posts/<id>?portal_type=2 and renders that JSON. The page adds
// with_recommend=true and a _signature; neither is needed, and with_recommend is what
// appended the "相关职位" (related jobs) block to rendered JDs, so it is turned off.
// An unknown/withdrawn id answers code 0 with no job_post_detail.
// jobs.bytedance.com rejects a Windows Chrome UA (405) and accepts macOS (see
// providers/feishu-jobs.mjs), hence MACOS_BROWSER_LIKE_USER_AGENT.
import { MACOS_BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { joinParts } from './_text.mjs';

export const hosts = ['jobs.bytedance.com'];
const RE = /^https:\/\/jobs\.bytedance\.com\/experienced\/position\/(\d+)(?:\/detail)?\/?(?:[?#]|$)/;

/** Pure: API JSON -> {text, final} | {text:'', closed}. Exported for tests. */
export function parseByteDanceJob(json, id) {
  if (!json || json.code !== 0) throw new Error(`bytedance: API error code=${json && json.code}`);
  const p = json.data && json.data.job_post_detail;
  if (!p || String(p.id) !== String(id)) return { text: '', closed: true };
  const cities = (p.city_list || []).map(c => c && c.name).filter(Boolean).join('/') || (p.city_info && p.city_info.name) || '';
  const facts = [cities, p.recruit_type && p.recruit_type.name, p.job_category && p.job_category.name, p.code && `职位 ID：${p.code}`]
    .filter(Boolean).join(' | ');
  const desc = String(p.description || '').trim();
  const req = String(p.requirement || '').trim();
  const body = joinParts([desc && `职位描述\n${desc}`, req && `职位要求\n${req}`]);
  return { text: body ? joinParts([p.title, facts, body]) : '', final: true };  // the record the page renders
}

export default {
  id: 'bytedance',
  hosts,
  matches: job => RE.test(job.url || ''),
  async fetch(job, ctx) {
    const id = RE.exec(job.url)[1];
    const json = await fetchJsonWithRetry(ctx, `https://jobs.bytedance.com/api/v1/job/posts/${id}?portal_type=2&with_recommend=false`, {
      headers: {
        'user-agent': MACOS_BROWSER_LIKE_USER_AGENT, accept: 'application/json, text/plain, */*',
        'website-path': 'society', 'portal-channel': 'office', 'portal-platform': 'pc', referer: job.url,
      },
      redirect: 'error', timeoutMs: 15_000,
    }, { retries: 1 });
    return parseByteDanceJob(json, id);
  },
};
