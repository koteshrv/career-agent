// Tech Mahindra (careers.techmahindra.com) is ASP.NET WebForms. A posting URL
// (CurrentOpportunity.aspx?JobCode=N) renders the search page; the JD lives on
// JobDetails.aspx, which reads the job from the SESSION that the search page's
// "Apply/Shortlist" postback sets. We replay what the page does: GET the search
// page (session cookie + __VIEWSTATE), post one card's button back with that
// card's hidden HdnJobCode set to our JobCode (the field is not event-validated),
// then GET JobDetails.aspx with the same cookies.
// An unknown code still renders some job, so the page's title must match the
// row's title; a delisted one says "This job does not belong to your country".
import { BROWSER_LIKE_USER_AGENT, fetchResponseWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['careers.techmahindra.com'];
const SITE = 'https://careers.techmahindra.com';
// The UpdatePanel that holds the job cards (from the page's PageRequestManager._initialize list).
const PANEL = 'ctl00$ContentPlaceHolder1$ctl03';

export const jobCode = url => {
  try {
    const u = new URL(url);
    if (u.hostname !== 'careers.techmahindra.com' || !/^\/currentopportunity\.aspx$/i.test(u.pathname)) return null;
    const c = u.searchParams.get('JobCode');
    return c && /^\d+$/.test(c) ? c : null;
  } catch { return null; }
};

const field = (html, name) => html.match(new RegExp(`id="${name}"\\s+value="([^"]*)"`))?.[1];
const norm = s => String(s || '').toLowerCase().replace(/&[a-z]+;|[^a-z0-9]+/g, '');

/** Pure: search page HTML + JobCode -> urlencoded async-postback body, or null if the form changed. Exported for tests. */
export function postbackBody(html, code) {
  const btn = html.match(/name="([^"]*\$btn_jobs)"/)?.[1];
  const vs = field(html, '__VIEWSTATE'), gen = field(html, '__VIEWSTATEGENERATOR'), ev = field(html, '__EVENTVALIDATION');
  if (!btn || vs == null || gen == null || ev == null) return null;
  return new URLSearchParams({
    'ctl00$ContentPlaceHolder1$ToolkitScriptManager1': `${PANEL}|${btn}`,
    __EVENTTARGET: '', __EVENTARGUMENT: '', __LASTFOCUS: '',
    __VIEWSTATE: vs, __VIEWSTATEGENERATOR: gen, __VIEWSTATEENCRYPTED: '', __EVENTVALIDATION: ev,
    [btn.replace(/btn_jobs$/, 'HdnJobCode')]: code,
    __ASYNCPOST: 'true',
    [btn]: 'Apply/Shortlist',
  }).toString();
}

/** Pure: JobDetails.aspx HTML -> {text, closed} | null (no JD section, or another job's). `now` is injectable. Exported for tests. */
export function parseTechMahindraJob(html, title = '', now = Date.now()) {
  const pageTitle = htmlToTextFull(html.match(/id="ctl00_ContentPlaceHolder1_lblDesignationName"[^>]*>([\s\S]*?)<\/label>/)?.[1]);
  const start = html.indexOf('id="ctl00_ContentPlaceHolder1_JDSetion"');
  if (!pageTitle || (title && norm(title) !== norm(pageTitle))) return null;
  // Shown for a posting that is no longer in the site's own full search (4 of 4
  // such JobCodes checked, Oct 2026), so it is the closed notice.
  if (start < 0) return /This job does not belong to your country/i.test(html) ? { text: '', closed: true } : null;
  const end = html.indexOf('id="DivFriend"', start);
  const body = htmlToTextFull(html.slice(html.indexOf('>', start) + 1, end < 0 ? undefined : html.lastIndexOf('<', end)))
    .replace(/^Recommend to friend\n/im, '');
  if (!body) return null;
  const degree = htmlToTextFull(html.match(/id="ctl00_ContentPlaceHolder1_dvDegree"[^>]*>([\s\S]*?)<\/div>/)?.[1]);
  // "Job Expiry Date : 03/11/2026" is dd/mm/yyyy.
  const exp = body.match(/Job Expiry Date\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/);
  const closed = !!exp && Date.UTC(+exp[3], +exp[2] - 1, +exp[1]) + 86_400_000 < now;
  return { text: joinParts([pageTitle, degree, body]), closed };
}

const cookiesOf = res => (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []).map(c => c.split(';')[0]);
const mergeCookies = (jar, res) => { for (const c of cookiesOf(res)) jar.set(c.split('=')[0], c); return [...jar.values()].join('; '); };

export default {
  id: 'tech-mahindra',
  hosts,
  matches: job => !!jobCode(job.url),
  async fetch(job, ctx) {
    const code = jobCode(job.url);
    if (!code) return null;
    const page = `${SITE}/CurrentOpportunity.aspx`;
    const base = { 'user-agent': BROWSER_LIKE_USER_AGENT };
    const opts = { redirect: 'error', timeoutMs: 15_000 };
    const jar = new Map();
    const get = await fetchResponseWithRetry(ctx, page, { ...opts, headers: { ...base, accept: 'text/html' } }, { retries: 1 });
    const body = postbackBody(await get.text(), code);
    if (!body) throw new Error('tech-mahindra: search page form fields not found');
    const post = await ctx.fetchResponse(page, {
      ...opts, method: 'POST', body,
      headers: { ...base, cookie: mergeCookies(jar, get), referer: page, 'x-requested-with': 'XMLHttpRequest',
        'x-microsoftajax': 'Delta=true', 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    });
    if (!(await post.text()).includes('JobDetails.aspx')) return null;  // the postback did not open the job
    const det = await ctx.fetchResponse(`${SITE}/JobDetails.aspx`, { ...opts, headers: { ...base, accept: 'text/html', cookie: mergeCookies(jar, post), referer: page } });
    return parseTechMahindraJob(await det.text(), job.title);
  },
};
