/** Pages worth indexing. The rest (profile, pipeline, drafts, settings, account) are one person's view. */
const PUBLIC_PATH = /^\/(jobs(\/[^/]+(\/[^/]+)?)?|portals|chatgpt|mcp|about|privacy|terms|contact|pricing|(help|blog)(\/[^/]+)?)$/;
const PUBLIC_PATH = /^\/(jobs(\/[^/]+(\/[^/]+)?)?|portals|analytics|open|status|about|privacy|terms|contact|pricing|(help|blog)(\/[^/]+)?)$/;

/**
 * The URL a crawler should treat as this page's own, on `siteUrl`, or null for a page that should not be indexed.
 * For you (/matches/:id) shows the same posting as /jobs/:id; the legacy ?job= link is that page too; a company's
 * postings (/jobs?company=X, linked from Companies) are their own page, other filters are not.
 */
export function canonicalUrl(siteUrl: string, pathname: string, search: string): string | null {
  const params = new URLSearchParams(search);
  let path = pathname.replace(/\/+$/, '') || '/';
  path = path.replace(/^\/matches\/(?=[^/]+$)/, '/jobs/');
  const legacyJob = params.get('job');
  if (path === '/jobs' && legacyJob) path = `/jobs/${encodeURIComponent(legacyJob)}`;
  if (!PUBLIC_PATH.test(path)) return null;
  const company = params.get('company');
  return `${siteUrl.replace(/\/+$/, '')}${path}${path === '/jobs' && company ? `?company=${encodeURIComponent(company)}` : ''}`;
}
