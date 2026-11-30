/** Pages worth indexing. The rest (profile, pipeline, drafts, settings, account) are one person's view. */
const PUBLIC_PATH = /^\/(|jobs(\/[^/]+(\/[^/]+)?)?|companies|analytics|open|status|about|methodology|privacy|terms|contact|refund|shipping|pricing|extension|compare\/[^/]+|skills(\/[^/]+)?|insights(\/[^/]+)?|companies\/[^/]+|(help|blog|docs)(\/[^/]+)?)$/;

/**
 * The URL a crawler should treat as this page's own, on `siteUrl`, or null for a page that should not be indexed.
 * For you (/matches/:id) shows the same posting as /jobs/:id; the legacy ?job= link is that page too; a company's
 * postings (/jobs?company=X, linked from Companies) are their own page, other filters are not. With `crawlerUrl` (the jobs host),
 * /jobs/:id, /companies/:slug and /skills/:skill point at its /j/, /c/ and /s/ pages instead.
 */
export function canonicalUrl(siteUrl: string, pathname: string, search: string, crawlerUrl?: string): string | null {
  const params = new URLSearchParams(search);
  let path = pathname.replace(/\/+$/, '') || '/';
  path = path.replace(/^\/matches\/(?=[^/]+$)/, '/jobs/');
  const legacyJob = params.get('job');
  if (path === '/jobs' && legacyJob) path = `/jobs/${encodeURIComponent(legacyJob)}`;
  if (!PUBLIC_PATH.test(path)) return null;
  // The crawler pages (API-rendered HTML with the job, company or skill in it) are the indexable copy of these; the SPA shell has none.
  const leaf = crawlerUrl && /^\/(jobs|companies|skills)\/([^/]+)$/.exec(path);
  if (leaf && crawlerUrl) return `${crawlerUrl.replace(/\/+$/, '')}/${{ jobs: 'j', companies: 'c', skills: 's' }[leaf[1] as 'jobs']}/${leaf[2]}`;
  const company = params.get('company');
  return `${siteUrl.replace(/\/+$/, '')}${path}${path === '/jobs' && company ? `?company=${encodeURIComponent(company)}` : ''}`;
}
