// Crawler pages for companies and skills on jobs.careeragent.fyi (/c/:slug, /s/:skill) and their sitemaps, the same pattern as /j/:id:
// real HTML with title, description, canonical (itself), h1 and internal links; people (not bots) are sent on to the SPA page.
// No Workers or Pages Functions on the web host (quota), so the API serves them and the edge caches them.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { getCompanyDetail, snap } from './stats';

const WEB = 'https://careeragent.fyi';
const JOBS = 'https://jobs.careeragent.fyi';
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const nice = (k: string) => k.replace(/-/g, ' ');
const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
type KC = { key: string; count: number };

function page(o: { title: string; description: string; self: string; app: string; h1: string; body: string }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${esc(o.title)}</title>
  <meta name="description" content="${esc(o.description)}">
  <link rel="canonical" href="${o.self}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(o.title)}">
  <meta property="og:description" content="${esc(o.description)}">
  <meta property="og:url" content="${o.self}">
  <meta name="twitter:card" content="summary">
  <script>if(!/bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|lighthouse|headless/i.test(navigator.userAgent))location.replace(${JSON.stringify(o.app)})</script>
</head>
<body>
  <h1>${esc(o.h1)}</h1>
  ${o.body}
  <p><a href="${o.app}">Open on CareerAgent</a></p>
</body>
</html>`;
}
const list = (title: string, rows: KC[] | undefined, href: (k: string) => string) =>
  rows?.length ? `<h2>${esc(title)}</h2><ul>${rows.slice(0, 10).map((r) => `<li><a href="${href(r.key)}">${esc(r.key)}</a> (${r.count})</li>`).join('')}</ul>` : '';
const html = (reply: FastifyReply, body: string) => reply.header('Cache-Control', 'public, s-maxage=86400').header('Content-Type', 'text/html; charset=utf-8').send(body);
const gone = (reply: FastifyReply) => reply.status(404).header('Cache-Control', 'public, s-maxage=3600').header('Content-Type', 'text/html; charset=utf-8')
  .send('<!DOCTYPE html><html><head><title>Not found</title><meta name="robots" content="noindex"></head><body><h1>Page not found</h1></body></html>');

/** A sitemap of /c/ or /s/ URLs; lastmod is the stats snapshot's own refresh time. */
async function entityMap(key: 'companies' | 'skills') {
  const s = await snap<any[]>(key);
  if (!s) return null;
  const mod = new Date(s.updated_at).toISOString().slice(0, 10);
  const rows = key === 'companies' ? s.data.filter((c) => c.jobs >= 1).map((c) => `c/${c.slug || slugOf(c.name)}`) : s.data.filter((k) => k.jobs >= 5).map((k) => `s/${k.skill}`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
    rows.slice(0, 50_000).map((p) => `\n  <url><loc>${JOBS}/${esc(encodeURI(p))}</loc><lastmod>${mod}</lastmod></url>`).join('') + `\n</urlset>`;
}

export async function seoEntityRoutes(app: FastifyInstance) {
  app.get('/c/:slug', async (request, reply) => {
    const slug = String((request.params as any).slug ?? '').toLowerCase().slice(0, 120);
    const d = /^[a-z0-9-]+$/.test(slug) ? await getCompanyDetail(slug) : null;
    if (!d || d.jobs < 1) return gone(reply);
    const skills = (d.top_skills as KC[] | undefined)?.slice(0, 4).map((s) => s.key).join(', ');
    const cities = (d.top_cities as KC[] | undefined)?.slice(0, 3).map((s) => s.key).join(', ');
    const description = String(d.about || `${d.jobs} open jobs at ${d.name}.${skills ? ` Top skills: ${skills}.` : ''}${cities ? ` Top cities: ${cities}.` : ''}`).slice(0, 300);
    return html(reply, page({
      title: `${d.name} jobs and hiring: ${d.jobs} open jobs | CareerAgent`, description, h1: `${d.name} jobs`,
      self: `${JOBS}/c/${slug}`, app: `${WEB}/companies/${slug}`,
      body: `<p>${esc(description)}</p><p><a href="${WEB}/jobs?company=${encodeURIComponent(d.name)}">All ${d.jobs} open jobs at ${esc(d.name)}</a></p>`
        + list('Top skills', d.top_skills, (k) => `${JOBS}/s/${encodeURIComponent(k)}`) + list('Top cities', d.top_cities, () => `${WEB}/jobs?company=${encodeURIComponent(d.name)}`)
        + list('Top roles', d.top_roles, () => `${WEB}/jobs?company=${encodeURIComponent(d.name)}`),
    }));
  });

  app.get('/s/:skill', async (request, reply) => {
    const skill = String((request.params as any).skill ?? '').toLowerCase().slice(0, 80);
    const s = /^[a-z0-9.+#-]+$/.test(skill) ? await snap<any>(`skill:${skill}`) : null;
    const d = s?.data;
    if (!d || d.jobs < 5) return gone(reply);
    const name = nice(d.skill);
    const cos = (d.top_companies as KC[] | undefined)?.slice(0, 3).map((c) => c.key).join(', ');
    const description = `${d.jobs} open ${name} jobs.${cos ? ` Top hiring companies: ${cos}.` : ''}`;
    return html(reply, page({
      title: `${name} jobs: ${d.jobs} open jobs | CareerAgent`, description, h1: `${name} jobs`,
      self: `${JOBS}/s/${encodeURIComponent(skill)}`, app: `${WEB}/skills/${encodeURIComponent(skill)}`,
      body: `<p>${esc(description)}</p><p><a href="${WEB}/jobs?skills=${encodeURIComponent(skill)}">Search ${esc(name)} jobs</a></p>`
        + list('Top companies', d.top_companies, (k) => `${JOBS}/c/${slugOf(k)}`) + list('Related skills', d.related_skills, (k) => `${JOBS}/s/${encodeURIComponent(k)}`)
        + list('Top cities', d.top_cities, () => `${WEB}/jobs?skills=${encodeURIComponent(skill)}`),
    }));
  });

  for (const key of ['companies', 'skills'] as const) {
    app.get(`/sitemap-${key}.xml`, async (_req, reply) => {
      const xml = await entityMap(key);
      if (!xml) return reply.status(503).header('Cache-Control', 'no-store').send({ error: 'Not ready' });
      return reply.header('Cache-Control', 'public, max-age=3600, s-maxage=43200').header('Content-Type', 'application/xml').send(xml);
    });
  }
}
