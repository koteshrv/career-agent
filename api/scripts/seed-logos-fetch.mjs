// Fetch homepage + icon candidates for {key, domain} pairs. Run inside the VPN network (scripts/logos-page-vpn.sh).
// usage: node scripts/seed-logos-fetch.mjs <pairs.json> <outDir>
// Writes <outDir>/<slug>/meta.json plus raw candidate files; selection/filtering happens offline (scripts/seed_logos_pick.py).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [pairsFile, outDir] = process.argv.slice(2);
const pairs = JSON.parse(readFileSync(pairsFile, 'utf8'));
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const GAP_MS = 260; // <= 4 req/s overall
let last = 0;
const slug = (k) => k.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '').toLowerCase();

async function get(url, binary = false) {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  try {
    const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA, accept: binary ? 'image/*,*/*;q=0.8' : 'text/html,*/*;q=0.8' }, signal: AbortSignal.timeout(10000) });
    const buf = Buffer.from(await res.arrayBuffer()).subarray(0, binary ? 2_000_000 : 600_000);
    return { ok: res.ok, status: res.status, url: res.url, type: res.headers.get('content-type') || '', buf };
  } catch (e) {
    return { ok: false, status: 0, url, type: '', buf: Buffer.alloc(0), err: String(e.message || e) };
  }
}

const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(2).find((x) => x !== undefined);

function parse(html, base) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim().slice(0, 200) || '';
  const og = [];
  const icons = [];
  for (const tag of html.match(/<(?:meta|link)\b[^>]*>/gi) || []) {
    const abs = (u) => { try { return new URL(u, base).href; } catch { return null; } };
    if (/^<meta/i.test(tag)) {
      const p = (attr(tag, 'property') || attr(tag, 'name') || '').toLowerCase();
      const c = attr(tag, 'content');
      if (c && (p === 'og:image' || p === 'twitter:image')) og.push(abs(c));
      if (c && p === 'og:site_name') og.push({ siteName: c });
    } else {
      const rel = (attr(tag, 'rel') || '').toLowerCase();
      const href = attr(tag, 'href');
      if (href && /(icon|mask-icon)/.test(rel)) {
        const sizes = attr(tag, 'sizes') || '';
        const px = Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/g)].map((m) => +m[1]));
        icons.push({ kind: rel.includes('apple') ? 'apple' : rel.includes('mask') ? 'mask' : 'icon', url: abs(href), px, type: attr(tag, 'type') || '' });
      }
    }
  }
  const abs = (u) => { try { return new URL(u, base).href; } catch { return null; } };
  const jsonld = [...html.matchAll(/"logo"\s*:\s*(?:"([^"]+)"|\{[^}]*?"url"\s*:\s*"([^"]+)")/g)].map((m) => abs(m[1] || m[2])).filter(Boolean).slice(0, 1);
  const imgs = (html.match(/<img\b[^>]*>/gi) || []).filter((t) => /logo/i.test(t) && !/logo[-_]?(?:white|inverse)|footer/i.test(t)).map((t) => attr(t, 'src') || attr(t, 'data-src')).filter((u) => u && !u.startsWith('data:')).map(abs).filter(Boolean).slice(0, 2);
  const manifest = (html.match(/<link\b[^>]*rel=["']?manifest[^>]*>/i) || []).map((t) => abs(attr(t, 'href') || ''))[0] || null;
  return { jsonld, imgs, manifest, title, ogImages: og.filter((x) => typeof x === 'string'), siteName: og.find((x) => x && x.siteName)?.siteName || '', icons: icons.filter((i) => i.url) };
}

mkdirSync(outDir, { recursive: true });
for (const { key, domain } of pairs) {
  const dir = join(outDir, slug(key));
  mkdirSync(dir, { recursive: true });
  const meta = { key, domain, home: null, title: '', siteName: '', candidates: [] };
  let page = await get(`https://${domain}/`);
  if (!page.ok && !domain.startsWith('www.')) page = await get(`https://www.${domain}/`);
  meta.home = { status: page.status, finalUrl: page.url, err: page.err };
  const html = page.buf.toString('utf8');
  const p = page.ok ? parse(html, page.url) : { title: '', ogImages: [], siteName: '', icons: [], jsonld: [], imgs: [], manifest: null };
  meta.title = p.title; meta.siteName = p.siteName;
  const base = page.ok ? page.url : `https://${domain}/`;
  const list = [];
  const apple = p.icons.filter((i) => i.kind === 'apple').sort((a, b) => b.px - a.px).slice(0, 2);
  const svg = p.icons.filter((i) => /svg/.test(i.type) || /\.svg(\?|$)/.test(i.url)).slice(0, 1);
  const png = p.icons.filter((i) => i.kind === 'icon' && !svg.includes(i)).sort((a, b) => b.px - a.px).slice(0, 2);
  for (const i of [...apple, ...svg, ...png]) list.push({ kind: i.kind, url: i.url, declaredPx: i.px });
  for (const u of p.jsonld) list.push({ kind: 'jsonld-logo', url: u, declaredPx: 0 });
  for (const u of p.imgs) list.push({ kind: 'img-logo', url: u, declaredPx: 0 });
  if (p.manifest) {
    const m = await get(p.manifest);
    try {
      const best = (JSON.parse(m.buf.toString('utf8')).icons || []).map((i) => ({ u: new URL(i.src, m.url).href, px: Math.max(0, ...[...String(i.sizes || '').matchAll(/(\d+)x\d+/g)].map((x) => +x[1])) })).sort((a, b) => b.px - a.px)[0];
      if (best) list.push({ kind: 'manifest', url: best.u, declaredPx: best.px });
    } catch {}
  }
  if (!apple.length) list.push({ kind: 'apple-default', url: new URL('/apple-touch-icon.png', base).href, declaredPx: 0 });
  for (const u of p.ogImages.slice(0, 1)) if (/logo/i.test(u)) list.push({ kind: 'og-logo', url: u, declaredPx: 0 });
  list.push({ kind: 'google-s2', url: `https://www.google.com/s2/favicons?domain=${domain}&sz=256`, declaredPx: 256 });
  const seen = new Set();
  let n = 0;
  for (const c of list) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    const r = await get(c.url, true);
    const rec = { ...c, status: r.status, finalUrl: r.url, contentType: r.type, bytes: r.buf.length, file: null };
    if (r.ok && r.buf.length > 80 && !/text\/html/i.test(r.type)) {
      rec.file = `${n++}-${c.kind}`;
      writeFileSync(join(dir, rec.file), r.buf);
    }
    meta.candidates.push(rec);
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log(key, '|', domain, '|', page.status, '|', meta.title.slice(0, 60), '|', meta.candidates.filter((c) => c.file).length, 'files');
}
