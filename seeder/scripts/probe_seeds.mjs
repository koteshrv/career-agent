#!/usr/bin/env node
// Probe seed-list candidates through our own provider modules (the same
// fetch() the seeder runs), classifying each board live / empty / dead / error.
// Counterpart of probe_seeds.py for ATSs whose module is the cheapest faithful
// probe (one list request: bamboohr, breezy, pinpoint, rippling, jazzhr, ...).
//
// Politeness: <=4 concurrent requests per registrable host, a global --rps cap,
// 429 honours Retry-After (clamped) with backoff, and a host that keeps
// answering 403/429 is dropped (its boards stay un-probed, blocked-node.json).
// ctx.maxPages = 1 is the modules' own health-check flag (no detail fetches,
// first page only), so a paged board's job count is then a lower bound.
//
// Usage: node scripts/probe_seeds.mjs --dir DIR [--ats a,b] [--rps 6] [--limit N]
// Resumable: appends to DIR/probed-node.jsonl and skips live/empty/dead rows.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const providersDir = path.join(here, '..', 'sources', 'providers');
const { loadProviders } = await import(path.join(providersDir, '_registry.mjs'));
const { makeHttpCtx, isRefusedRedirectError } = await import(path.join(providersDir, '_http.mjs'));
console.log = console.error; // modules log to stdout; keep our stdout quiet

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const dir = opt('dir');
if (!dir) { console.error('--dir required'); process.exit(2); }
const RPS = Number(opt('rps', 6));
const LIMIT = Number(opt('limit', 0));
// --browser: run each board through the module's browser transport (what curated darwinbox
// entries use), one board at a time with a pause between boards; no CAPTCHA/login handling.
const BROWSER = argv.includes('--browser');
const PAUSE_MS = Number(opt('pause', 3000));
const PER_HOST = 4, BLOCK_AFTER = 12, RETRY_AFTER_CAP = 120_000;

// candidate ats -> [provider id, careers_url builder]
const SPEC = {
  bamboohr: ['bamboohr', (r) => `https://${r.slug.toLowerCase()}.bamboohr.com/careers`],
  breezy: ['breezy', (r) => `https://${r.slug.toLowerCase()}.breezy.hr`],
  pinpoint: ['pinpoint', (r) => `https://${r.slug.toLowerCase()}.pinpointhq.com`],
  rippling: ['rippling', (r) => `https://ats.rippling.com/${encodeURIComponent(r.slug)}/jobs`],
  jazzhr: ['jazzhr', (r) => `https://${r.slug.toLowerCase()}.applytojob.com`],
  jobvite: ['jobvite', (r) => `https://jobs.jobvite.com/${encodeURIComponent(r.slug)}`],
  keka: ['keka', (r) => `https://${r.slug.toLowerCase()}.keka.com/careers/`],
  gem: ['gem', (r) => `https://jobs.gem.com/${encodeURIComponent(r.slug)}`],
  join_com: ['join', (r) => `https://join.com/companies/${encodeURIComponent(r.slug)}`],
  darwinbox: ['darwinbox', (r) => r.url],
  paylocity: ['paylocity', (r) => `https://recruiting.paylocity.com/Recruiting/Jobs/All/${r.slug}`],
  recruiterbox: ['trakstar', (r) => `https://${r.slug.toLowerCase()}.hire.trakstar.com`],
  // URL-keyed ATSs: the module derives its API from the careers URL itself.
  // icims ignores ctx.maxPages, so `pages` ends its page walk after N requests.
  icims: ['icims', (r) => r.url, { pages: 1 }],
  successfactors: ['successfactors', (r) => r.url],
  cornerstone: ['csod', (r) => r.url],
  adp: ['adp-workforcenow', (r) => r.url],
  taleo: ['taleo', (r) => r.url],
  moka: ['mokahr', (r) => r.url],
  avature: ['avature', (r) => r.url],
  ukg: ['ultipro', (r) => r.url],
  phenom: ['phenom', (r) => r.url],
  eightfold: ['eightfold', (r) => r.url],
  // Oracle CE: one first-page request, built with the module's own buildApiUrl.
  oracle: ['oraclecloud', (r) => r.url, { custom: 'oracle' }],
};
const want = new Set((opt('ats', Object.keys(SPEC).join(','))).split(',').map((s) => s.trim()));

const INDIA = /\bIndia\b|\b(?:Bengaluru|Bangalore|Mumbai|Pune|Hyderabad|Chennai|Gurgaon|Gurugram|Noida|Kolkata|Ahmedabad|Kochi|Jaipur|Coimbatore|Chandigarh|Thiruvananthapuram|Trivandrum|Indore|Mohali|New Delhi|Delhi NCR)\b/i;

const outPath = path.join(dir, 'probed-node.jsonl');
const done = new Set();
if (fs.existsSync(outPath)) {
  for (const line of fs.readFileSync(outPath, 'utf8').split('\n')) {
    try { const r = JSON.parse(line); if (['live', 'empty', 'dead'].includes(r.status)) done.add(r.ats + '\t' + r.key); } catch { /* skip */ }
  }
}
const byAts = {};
for (const line of fs.readFileSync(path.join(dir, 'candidates.jsonl'), 'utf8').split('\n')) {
  if (!line) continue;
  const r = JSON.parse(line);
  if (want.has(r.ats) && SPEC[r.ats] && !done.has(r.ats + '\t' + r.key)) (byAts[r.ats] ||= []).push(r);
}
let rows = [];
const lists = Object.values(byAts);
while (lists.some((l) => l.length)) for (const l of lists) if (l.length) rows.push(l.shift());
if (LIMIT) rows = rows.slice(0, LIMIT);

// ---- politeness ----------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextSlot = 0;
async function pace() {
  const now = Date.now();
  nextSlot = Math.max(nextSlot + 1000 / RPS, now);
  const wait = nextSlot - now;
  if (wait > 0) await sleep(wait);
  await sleep(20 + Math.random() * 100);
}
const group = (host) => host.split('.').slice(-2).join('.');
const sems = new Map(); // group -> {n, q}
async function acquire(g) {
  let s = sems.get(g); if (!s) sems.set(g, s = { n: 0, q: [] });
  if (s.n >= PER_HOST) await new Promise((r) => s.q.push(r));
  s.n++;
  return () => { s.n--; s.q.shift()?.(); };
}
const consec = new Map(); const blocked = new Map();

function politeCtx(pages = Infinity) {
  const ctx = makeHttpCtx();
  let n = 0;
  for (const m of ['fetchJson', 'fetchText', 'fetchResponse']) {
    const orig = ctx[m];
    ctx[m] = async (url, o = {}) => {
      const g = group(new URL(url).hostname);
      let backoff = 2000;
      if (m === 'fetchText' && ++n > pages) return ''; // simulated end of list
      for (let attempt = 0; ; attempt++) {
        if (blocked.has(g)) { const e = new Error('host blocked'); e.blocked = g; throw e; }
        await pace();
        const release = await acquire(g);
        try {
          const res = await orig(url, o);
          consec.set(g, 0);
          return res;
        } catch (err) {
          const st = err?.status;
          if (st === 403 || st === 429) {
            const c = (consec.get(g) || 0) + 1; consec.set(g, c);
            if (c >= BLOCK_AFTER) { blocked.set(g, { status: st, at: new Date().toISOString() }); console.error(`[blocked] ${g} kept answering ${st}`); }
          } else consec.set(g, 0);
          if ((st === 429 || st >= 500) && attempt < 3 && !blocked.has(g)) {
            const ra = Number(err.retryAfter);
            await sleep((Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, RETRY_AFTER_CAP) : backoff) * (1 + Math.random() * 0.3));
            backoff *= 2; continue;
          }
          throw err;
        } finally { release(); }
      }
    };
  }
  ctx.maxPages = 1;
  return ctx;
}

// ---- probe ---------------------------------------------------------------
const providers = await loadProviders(providersDir);
const oracle = await import(path.join(providersDir, 'oraclecloud.mjs'));
const ORACLE_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.oraclecloud(?:[1-9][0-9]?)?\.com$/;
// One request, the same URL oraclecloud.mjs builds for its first page (100 rows):
// TotalJobsCount is the board size, the rows give a sample for the India count.
async function probeOracle(rec, out) {
  const u = new URL(rec.url);
  if (u.protocol !== 'https:' || !ORACLE_HOST.test(u.hostname)) { out.status = 'dead'; out.error = 'bad_host'; return; }
  const seg = u.pathname.split('/').filter(Boolean);
  const i = seg.indexOf('sites');
  const site = { host: u.hostname, lang: seg[seg.indexOf('CandidateExperience') + 1] || 'en', siteNumber: (i >= 0 && seg[i + 1]) || 'CX_1', locationId: null };
  const json = await politeCtx().fetchJson(oracle.buildApiUrl(site, 0, 100), {
    redirect: 'error', headers: { Accept: 'application/json' },
  });
  const item = Array.isArray(json?.items) ? json.items[0] : null;
  if (!item || typeof item.TotalJobsCount !== 'number') throw new Error('oracle: no TotalJobsCount');
  const rows = oracle.parseOracleResponse(json, site, out.name);
  out.jobs = item.TotalJobsCount;
  const ind = rows.filter((j) => INDIA.test(j.location || '')).length;
  out.india = rows.length && out.jobs > rows.length ? Math.round(ind / rows.length * out.jobs) : ind; // rough when sampled
  if (out.jobs > rows.length) out.capped = true;
  Object.assign(out, topTitle(rows.map((j) => j.title)));
  if (rows[0]) out.sample = String(rows[0].title).slice(0, 80);
  out.status = out.jobs ? 'live' : 'empty';
}
const stats = { done: 0, live: 0, empty: 0, dead: 0, error: 0 };
const t0 = Date.now();
const topTitle = (titles) => {
  const c = new Map();
  for (const t of titles) { const k = String(t || '').trim().toLowerCase(); if (k) c.set(k, (c.get(k) || 0) + 1); }
  let top = '', n = 0; for (const [k, v] of c) if (v > n) { top = k; n = v; }
  return { top_title: top.slice(0, 80), top_n: n, distinct: c.size };
};

async function probe(rec) {
  const [id, build, o = {}] = SPEC[rec.ats];
  const out = { ats: rec.ats, key: rec.key, slug: rec.slug, name: rec.name || rec.slug, status: 'error', jobs: 0, india: 0, http: null, error: null };
  const provider = providers.get(id);
  try {
    if (o.custom === 'oracle') await probeOracle(rec, out);
    else {
      const entry = { name: out.name, provider: id, careers_url: build(rec), max_pages: 1 };
      const det = provider.detect ? provider.detect(entry) : null;
      let ctx, close = async () => {};
      if (BROWSER) {
        const { makeBrowserCtx } = await import(path.join(providersDir, '_browser.mjs'));
        ({ ctx, close } = await makeBrowserCtx(entry.careers_url));
        ctx.maxPages = 1;
      } else ctx = politeCtx(o.pages);
      let jobs;
      try { jobs = await provider.fetch(det ? { ...entry, ...det, keywords: [] } : entry, ctx); } finally { await close(); }
      if (BROWSER) await sleep(PAUSE_MS);
      out.jobs = jobs.length;
      out.india = jobs.filter((j) => INDIA.test(j.location || '')).length;
      Object.assign(out, topTitle(jobs.map((j) => j.title)));
      if (jobs[0]) out.sample = String(jobs[0].title).slice(0, 80);
      out.status = jobs.length ? 'live' : 'empty';
    }
  } catch (err) {
    const st = err?.status; out.http = st ?? null;
    if (err?.blocked) { stats.skipped = (stats.skipped || 0) + 1; return; } // not written: a rerun retries it
    if ([400, 404, 410, 422].includes(st) || isRefusedRedirectError(err)) { out.status = 'dead'; out.error = st ? String(st) : 'redirect'; }
    else out.error = String(err?.message || err).slice(0, 120);
  }
  out.ts = new Date().toISOString();
  fs.appendFileSync(outPath, JSON.stringify(out) + '\n');
  stats[out.status]++; stats.done++;
  if (stats.done % 200 === 0) progress();
}
function progress() {
  const el = (Date.now() - t0) / 1000, rate = stats.done / el;
  console.error(`[probe-node] ${stats.done}/${rows.length} live ${stats.live} empty ${stats.empty} dead ${stats.dead} error ${stats.error} | ${rate.toFixed(1)}/s ETA ${Math.round((rows.length - stats.done) / rate / 60)}m`);
}

console.error(`[probe-node] ${rows.length} to probe, ${done.size} already done, rps ${RPS}`);
let idx = 0;
await Promise.all(Array.from({ length: BROWSER ? 1 : 40 }, async () => { while (idx < rows.length) await probe(rows[idx++]); }));
progress();
if (blocked.size) fs.writeFileSync(path.join(dir, 'blocked-node.json'), JSON.stringify(Object.fromEntries(blocked), null, 1));
