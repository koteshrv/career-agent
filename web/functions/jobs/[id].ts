// Link-preview and search crawlers run no JavaScript, so /jobs/:id would show them the app shell. For them (and only
// them) serve the API's server-rendered job page, which carries the title, description and Open Graph tags.
// People get the app as usual.
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|slack|linkedin|twitter|discord|preview|embedly/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const onRequestGet: PagesFunction = async ({ request, params, next }) => {
  const id = String(params.id ?? '');
  if (!BOT.test(request.headers.get('user-agent') ?? '') || !UUID.test(id)) return next();
  const res = await fetch(`https://api.careeragent.fyi/v1/seo/jobs/${id}`).catch(() => null);
  if (!res || (!res.ok && res.status !== 410)) return next();
  // 410 (expired job) must reach the crawler as 410, not fall through to the app shell's 200.
  return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
};
