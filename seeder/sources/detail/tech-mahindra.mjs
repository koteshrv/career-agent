// Tech Mahindra (ASP.NET WebForms): config/jd_rules/tech-mahindra.json describes the
// flow and holds every id, field name and notice text. Plugin because the JD page reads
// the job from the SESSION a search-page postback sets: GET the search page (cookie +
// __VIEWSTATE), post one card's button back with its HdnJobCode set to our JobCode (the
// field is not event-validated), then GET JobDetails.aspx with the same cookies.
import { BROWSER_LIKE_USER_AGENT, fetchResponseWithRetry } from '../providers/_http.mjs';
import { compiledRule, pluginDetailer } from './_rules.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const c = compiledRule('tech-mahindra');
const P = c.params;
const RE = {
  button: new RegExp(P.card_button_re), title: new RegExp(P.title_re), degree: new RegExp(P.degree_re),
  closed: new RegExp(P.closed_re, 'i'), expiry: new RegExp(P.expiry_re), strip: new RegExp(P.jd_strip_re, 'im'),
  suffix: new RegExp(`${P.card_button_suffix}$`),
};

export const jobCode = url => c.match({ url })?.JobCode ?? null;

const field = (html, name) => html.match(new RegExp(`id="${name}"\\s+value="([^"]*)"`))?.[1];
const norm = s => String(s || '').toLowerCase().replace(/&[a-z]+;|[^a-z0-9]+/g, '');

/** Pure: search page HTML + JobCode -> urlencoded async-postback body, or null if the form changed. */
export function postbackBody(html, code) {
  const btn = html.match(RE.button)?.[1];
  const vs = field(html, '__VIEWSTATE'), gen = field(html, '__VIEWSTATEGENERATOR'), ev = field(html, '__EVENTVALIDATION');
  if (!btn || vs == null || gen == null || ev == null) return null;
  return new URLSearchParams({
    [P.script_manager]: `${P.update_panel}|${btn}`,
    __EVENTTARGET: '', __EVENTARGUMENT: '', __LASTFOCUS: '',
    __VIEWSTATE: vs, __VIEWSTATEGENERATOR: gen, __VIEWSTATEENCRYPTED: '', __EVENTVALIDATION: ev,
    [btn.replace(RE.suffix, P.card_job_field_suffix)]: code,
    __ASYNCPOST: 'true',
    [btn]: P.card_button_value,
  }).toString();
}

/** Pure: JobDetails.aspx HTML -> {text, closed} | null (no JD section, or another job's). `now` is injectable. */
export function parseTechMahindraJob(html, title = '', now = Date.now()) {
  const pageTitle = htmlToTextFull(html.match(RE.title)?.[1]);
  const start = html.indexOf(P.jd_start);
  if (!pageTitle || (title && norm(title) !== norm(pageTitle))) return null;
  if (start < 0) return RE.closed.test(html) ? { text: '', closed: true } : null;
  const end = html.indexOf(P.jd_end, start);
  const body = htmlToTextFull(html.slice(html.indexOf('>', start) + 1, end < 0 ? undefined : html.lastIndexOf('<', end))).replace(RE.strip, '');
  if (!body) return null;
  const degree = htmlToTextFull(html.match(RE.degree)?.[1]);
  const exp = body.match(RE.expiry);  // dd/mm/yyyy
  const closed = !!exp && Date.UTC(+exp[3], +exp[2] - 1, +exp[1]) + 86_400_000 < now;
  return { text: joinParts([pageTitle, degree, body]), closed };
}

const cookiesOf = res => (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []).map(x => x.split(';')[0]);
const mergeCookies = (jar, res) => { for (const x of cookiesOf(res)) jar.set(x.split('=')[0], x); return [...jar.values()].join('; '); };

export const { hosts } = c;
export default pluginDetailer('tech-mahindra', {
  parse: (body, { job }) => parseTechMahindraJob(body, job.title),
  async fetch(job, ctx, { JobCode: code }) {
    const page = P.site + P.search_path;
    const base = { 'user-agent': BROWSER_LIKE_USER_AGENT };
    const opts = { redirect: 'error', timeoutMs: P.timeout_ms };
    const jar = new Map();
    const get = await fetchResponseWithRetry(ctx, page, { ...opts, headers: { ...base, accept: 'text/html' } }, { retries: 1 });
    const body = postbackBody(await get.text(), code);
    if (!body) throw new Error('tech-mahindra: search page form fields not found');
    const post = await ctx.fetchResponse(page, {
      ...opts, method: 'POST', body,
      headers: { ...base, cookie: mergeCookies(jar, get), referer: page, 'x-requested-with': 'XMLHttpRequest',
        'x-microsoftajax': 'Delta=true', 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    });
    if (!(await post.text()).includes(P.postback_success_marker)) return null;  // the postback did not open the job
    const det = await ctx.fetchResponse(P.site + P.details_path, { ...opts, headers: { ...base, accept: 'text/html', cookie: mergeCookies(jar, post), referer: page } });
    return parseTechMahindraJob(await det.text(), job.title);
  },
});
