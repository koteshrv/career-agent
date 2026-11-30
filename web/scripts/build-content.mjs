// After `vite build`: one static HTML file per help article and blog post, so crawlers that run no JavaScript
// still get the article, its title, description, canonical URL and JSON-LD. The SPA mounts on top and replaces #root.
// Also writes dist/blog/rss.xml and adds every article to dist/sitemap-static.xml. No dependencies beyond the app's own.
//
// The legal pages (/privacy, /terms, /refund, /shipping, /contact) are TSX, so they are built for Node first with
// Vite's SSR mode (src/ssr/legal.tsx -> dist-ssr/), rendered into dist/<page>.html the same way, and dist-ssr is
// deleted so it is never deployed. public/sitemap-static.xml already lists them.
//
// Files are dist/help/<slug>.html, not dist/help/<slug>/index.html: Cloudflare Pages serves x.html at /x but redirects
// /x/index.html to /x/, and every canonical on the site (src/lib/canonical.ts) has no trailing slash.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { build } from 'vite';
import { routeConfig } from '../src/lib/routeMeta.ts';
import { BETA_FREE } from '../src/lib/beta.ts';
import { SKILL_PAGES, CITY_PAGES, landing } from '../src/lib/seoPages.ts';
import { COMPARE_PAGES, COMPARE_CHECKED, compareMeta } from '../src/lib/comparePages.ts';
import { shown, parseArticle, sortArticles, articleTitle, formatDate, docHeadings, docsEditUrl, remarkDocs, SECTIONS } from '../src/lib/articles.ts';

if (process.env.VITE_APP_MODE === 'selfhosted') {
  console.log('build-content: self-hosted build, no help, blog or docs pages');
  process.exit(0);
}

const root = new URL('..', import.meta.url);
const dist = new URL('dist/', root);
const SITE = (process.env.VITE_SITE_URL || 'https://careeragent.fyi').replace(/\/+$/, '');
const template = readFileSync(new URL('index.html', dist), 'utf8');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Replace one piece of the built index.html, failing the build if index.html no longer has it. */
function swap(html, pattern, replacement) {
  if (!pattern.test(html)) throw new Error(`build-content: index.html has no ${pattern}`);
  return html.replace(pattern, replacement);
}

function writePage(path, { title, description, body, type = 'website', jsonLd }) {
  const url = `${SITE}${path}`;
  let html = swap(template, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  for (const [attr, key, value] of [
    ['name', 'description', description], ['property', 'og:title', title], ['property', 'og:description', description],
    ['name', 'twitter:title', title], ['name', 'twitter:description', description], ['property', 'og:type', type],
  ]) html = swap(html, new RegExp(`(<meta ${attr}="${key}" content=")[^"]*(")`), `$1${esc(value)}$2`);
  const head = [
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<link rel="alternate" type="application/rss+xml" title="CareerAgent Blog" href="${SITE}/blog/rss.xml" />`,
    // `<` escaped so no article text can close the script element.
    jsonLd && `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`,
  ].filter(Boolean).join('\n    ');
  html = swap(html, /<\/head>/, `    ${head}\n  </head>`);
  html = swap(html, /\s*<noscript>[\s\S]*?<\/noscript>/, ''); // the site-wide fallback; this page has its own content
  html = swap(html, /<div id="root"><\/div>/, `<div id="root"><main style="max-width:800px;margin:0 auto;padding:32px 16px">${body}</main></div>`);
  const file = new URL(`.${path}.html`, dist);
  mkdirSync(new URL('.', file), { recursive: true });
  writeFileSync(file, html);
  return url;
}

const ssrDir = new URL('dist-ssr/', root);
await build({ root: fileURLToPath(root), logLevel: 'warn', build: { ssr: 'src/ssr/legal.tsx', outDir: fileURLToPath(ssrDir), emptyOutDir: true } });
let legal_count = 0;
try {
  const legal = await import(new URL('legal.js', ssrDir).href);
  legal_count = legal.LEGAL_PATHS.length;
  for (const path of legal.LEGAL_PATHS) writePage(path, legal.render(path));
} finally {
  rmSync(ssrDir, { recursive: true, force: true });
}

const sitemap = [];
const rssItems = [];
for (const section of /** @type {const} */ (['help', 'blog', 'docs'])) {
  const { path, name, description } = SECTIONS[section];
  // The docs are the repo's docs/self-hosting/*.md (the pages GitHub shows), one level above web/; help and blog live in web/content/.
  const dir = section === 'docs' ? new URL('../docs/self-hosting/', root) : new URL(`content/${section}/`, root);
  const list = sortArticles(section, shown(readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => parseArticle(f.slice(0, -3), readFileSync(new URL(f, dir), 'utf8'))), BETA_FREE));

  const links = list.map((a) => `<li><a href="${path}/${a.slug}">${esc(a.title)}</a><p>${esc(a.description)}</p></li>`).join('');
  sitemap.push({ loc: writePage(path, { title: `${name} | CareerAgent`, description, body: `<h1>${esc(name)}</h1><p>${esc(description)}</p><ul>${links}</ul>` }), lastmod: list.map((a) => a.updated).sort().at(-1) });

  for (const a of list) {
    const url = `${SITE}${path}/${a.slug}`;
    const article = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: section === 'docs' ? [remarkGfm, remarkDocs] : [remarkGfm] }, a.body));
    const dated = section === 'blog' ? `<p><time datetime="${a.date}">${formatDate(a.date)}</time></p>` : `<p>Updated <time datetime="${a.updated}">${formatDate(a.updated)}</time></p>`;
    const org = { '@type': 'Organization', name: 'CareerAgent', url: SITE };
    // Docs: the page list and this page's headings as plain links (the SPA's sidebar), the edit link, and a BreadcrumbList next to the TechArticle.
    const docsExtra = section === 'docs'
      ? `<nav aria-label="Docs"><p>${esc(name)}</p><ul>${list.map((d) => `<li><a href="${path}/${d.slug}">${esc(d.label ?? d.title)}</a></li>`).join('')}</ul></nav>`
        + `<p><a href="${docsEditUrl(a.slug)}">Edit this page on GitHub</a></p>`
      : '';
    const toc = section === 'docs' ? `<nav aria-label="On this page"><ul>${docHeadings(a.body).filter((h) => h.level === 2).map((h) => `<li><a href="#${h.id}">${esc(h.text)}</a></li>`).join('')}</ul></nav>` : '';
    const article_ld = {
      '@context': 'https://schema.org', '@type': section === 'blog' ? 'BlogPosting' : section === 'docs' ? 'TechArticle' : 'Article',
      headline: a.title, description: a.description, datePublished: a.date, dateModified: a.updated,
      url, mainEntityOfPage: url, author: org, publisher: org, image: `${SITE}/social-preview-v3.png`,
    };
    const crumbs = { '@type': 'BreadcrumbList', itemListElement: [[name, `${SITE}${path}`], [a.label ?? a.title, url]].map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item })) };
    writePage(`${path}/${a.slug}`, {
      title: articleTitle(section, a.title), description: a.description, type: 'article',
      body: `<p><a href="${path}">${esc(name)}</a></p><article><h1>${esc(a.title)}</h1>${dated}${toc}${article}</article>${docsExtra}`,
      jsonLd: section === 'docs' ? { '@context': 'https://schema.org', '@graph': [{ ...article_ld, '@context': undefined }, crumbs] } : article_ld,
    });
    sitemap.push({ loc: url, lastmod: a.updated });
    if (section === 'blog') rssItems.push(`    <item>\n      <title>${esc(a.title)}</title>\n      <link>${url}</link>\n      <guid isPermaLink="true">${url}</guid>\n      <pubDate>${new Date(`${a.date}T00:00:00Z`).toUTCString()}</pubDate>\n      <description>${esc(a.description)}</description>\n    </item>`);
  }
}

// Public app pages the SPA owns (live lists, prices): a title, description, canonical, h1 and a few links for crawlers that run no
// JavaScript. The SPA replaces #root on load. Each needs no _redirects rule (see the notes there and scripts/redirects.test.ts).
const PRERENDER = {
  '/jobs': ['Search open jobs', 'Search open jobs taken straight from employers’ own career sites, by skill, city, seniority, experience and work mode. No account needed.', [['/jobs/react/bengaluru', 'React jobs in Bengaluru'], ['/companies', 'Companies hiring'], ['/skills', 'Skills in demand']]],
  '/companies': ['Companies hiring', 'Every employer CareerAgent indexes, with live open-job counts; open a company to see its postings.', [['/jobs', 'Search jobs'], ['/insights', 'Job market insights']]],
  '/skills': ['Skills in demand', 'The skills employers ask for in open jobs, with live counts and the roles and companies hiring for each.', [['/jobs', 'Search jobs'], ['/insights', 'Job market insights']]],
  '/insights': ['Job market insights', 'Open jobs by category, with live counts, top skills and the companies hiring.', [['/skills', 'Skills in demand'], ['/companies', 'Companies hiring']]],
  '/pricing': ['Pricing', 'Search, ranking, the application pipeline and extension autofill are free, with a few AI credits to try. Pro is a one-time ₹149 30-day pass with 200 AI credits for match scores, tailored resumes and drafts, plus instant job-match alerts. No auto-renew, no subscription.', [['/methodology', 'Ranking methodology'], ['/help/billing-and-refunds', 'Billing and refunds'], ['/refund', 'Cancellation and refunds']]],
  '/extension': ['The CareerAgent browser extension', 'Install the CareerAgent browser extension from the Chrome Web Store to autofill application forms and save applications to your pipeline. It never signs in or submits for you.', [['/help/browser-extension', 'How the extension works'], ['/jobs', 'Search jobs']]],
};
for (const [path, [h1, text, links]] of Object.entries(PRERENDER)) {
  const { title, description = text } = routeConfig[path];
  writePage(path, { title, description, body: `<h1>${esc(h1)}</h1><p>${esc(text)}</p><ul>${links.map(([href, label]) => `<li><a href="${href}">${esc(label)}</a></li>`).join('')}</ul>` });
}

// Skill x city landing pages: static HTML with the intro and internal links; the SPA mounts over it and loads the live list.
const today = new Date().toISOString().slice(0, 10);
for (const s of SKILL_PAGES) {
  for (const c of CITY_PAGES) {
    const l = landing(s.slug, c.slug);
    const others = CITY_PAGES.filter((x) => x.slug !== c.slug).map((x) => `<li><a href="/jobs/${s.slug}/${x.slug}">${esc(s.name)} jobs in ${esc(x.name)}</a></li>`).join('');
    sitemap.push({ loc: writePage(`/jobs/${s.slug}/${c.slug}`, {
      title: l.title, description: l.description,
      body: `<h1>${esc(l.h1)}</h1><p>${esc(l.intro)}</p><p><a href="${esc(l.searchHref)}">Search all ${esc(s.name)} jobs in ${esc(c.name)}</a></p><ul>${others}</ul>`,
    }), lastmod: today });
  }
}

// Comparison pages (/compare/<slug>): static HTML with the whole comparison; the SPA mounts over it.
for (const p of COMPARE_PAGES) {
  const list = (title, items) => `<h2>${esc(title)}</h2><ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
  const others = COMPARE_PAGES.filter((x) => x.slug !== p.slug).map((x) => `<li><a href="/compare/${x.slug}">CareerAgent and ${esc(x.name)}</a></li>`).join('');
  sitemap.push({ loc: writePage(`/compare/${p.slug}`, {
    ...compareMeta(p),
    body: `<h1>CareerAgent and ${esc(p.name)}</h1><p>${esc(p.what)}</p><p>What we say about ${esc(p.name)} comes from its own site (<a href="${esc(p.source.href)}">${esc(p.source.label)}</a>), read on ${COMPARE_CHECKED}.</p>`
      + list(`What ${p.name} does well`, p.theirs) + list('What CareerAgent does differently', p.ours) + list('Where CareerAgent is weaker', p.weaker)
      + `<h2>Which to pick</h2><p>${esc(p.name)}: ${esc(p.choose.them)}</p><p>CareerAgent: ${esc(p.choose.us)}</p><p><a href="/jobs">Search jobs</a></p><ul>${others}</ul>`,
  }), lastmod: today });
}

writeFileSync(new URL('blog/rss.xml', dist), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>CareerAgent Blog</title>
    <link>${SITE}/blog</link>
    <atom:link href="${SITE}/blog/rss.xml" rel="self" type="application/rss+xml" />
    <description>${esc(SECTIONS.blog.description)}</description>
    <language>en-in</language>
${rssItems.join('\n')}
  </channel>
</rss>
`);

const sitemapFile = new URL('sitemap-static.xml', dist);
const urls = sitemap.map((u) => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`).join('\n');
writeFileSync(sitemapFile, swap(readFileSync(sitemapFile, 'utf8'), /<\/urlset>/, `${urls}\n</urlset>`));
// /sitemap.xml lists this site's own file; the job pages have their own index on jobs.careeragent.fyi (robots.txt lists both).
const jobMaps = [];
writeFileSync(new URL('sitemap.xml', dist), `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[`${SITE}/sitemap-static.xml`, ...jobMaps].map((u) => `  <sitemap><loc>${u}</loc></sitemap>`).join('\n')}
</sitemapindex>
`);
console.log(`build-content: ${sitemap.length} pages, ${rssItems.length} RSS items, ${legal_count} static pages`);
