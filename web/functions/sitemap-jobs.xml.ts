// The job sitemap is built by the API, but a sitemap index may only list sitemaps on its own host
// (and robots.txt disallows /v1/), so this serves it at careeragent.fyi/sitemap-jobs.xml.
export const onRequestGet: PagesFunction = async () => {
  const res = await fetch('https://api.careeragent.fyi/v1/seo/sitemap.xml');
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
};
