// /sitemap-jobs/fresh.xml and /sitemap-jobs/<n>.xml: the API's job sitemap shards, proxied onto this host.
export const onRequestGet: PagesFunction = async ({ params }) => {
  const name = String(params.name ?? '');
  if (!/^(fresh|\d{1,4})\.xml$/.test(name)) return new Response('Not found', { status: 404 });
  const res = await fetch(`https://api.careeragent.fyi/v1/seo/sitemap-jobs/${name}`);
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
};
