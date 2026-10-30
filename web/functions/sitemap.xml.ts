// The sitemap index is built by the API (static pages + job shards + fresh jobs); a sitemap may only list URLs on its
// own host and robots.txt disallows /v1/, so it is served here.
export const onRequestGet: PagesFunction = async () => {
  const res = await fetch('https://api.careeragent.fyi/v1/seo/sitemap.xml');
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
};
