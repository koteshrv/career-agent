// CLI: node sources/fetch-detail.mjs '<job json>'  -> {"text","closed","via"[,"final"]} | {"none":true} | {"error":"..."}
//      node sources/fetch-detail.mjs --list         -> [{"id","hosts":[...]}]
//      node sources/fetch-detail.mjs --validate     -> {"ok":true,"rules":N} | {"error"} (exit 1): every
//                                                      config/jd_rules file compiles and every plugin loads
//      node sources/fetch-detail.mjs --fixtures     -> [{"id","text","closed","final"} | {"id","error"}]: each
//                                                      rule's canary.fixture through its parser, offline
// Exits 0 except --validate; the Python caller treats {"error"} like {"none"}.
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadDetailers, findDetailer } from './detail/_registry.mjs';
import { compileRule, loadRules } from './detail/_rules.mjs';
import { makeHttpCtx } from './providers/_http.mjs';

const TIMEOUT_MS = 20_000;
const BROWSER_TIMEOUT_MS = 25_000;  // launch + page load + the request; stays inside Python's DETAIL_FETCH_TIMEOUT
const MAX_CHARS = 60_000;

const out = obj => process.stdout.write(JSON.stringify(obj) + '\n', () => process.exit(0));

export async function run(job, detailers, ctx, timeoutMs) {
  const d = findDetailer(detailers, job);
  if (!d) return { none: true };
  timeoutMs ??= d.limits?.timeout_ms ?? TIMEOUT_MS;
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs); });
  try {
    const r = await Promise.race([d.fetch(job, ctx), timeout]);
    if (!r || (!r.text && !r.closed && !r.final)) return { none: true };
    // final: this is everything the platform publishes for the posting, so the
    // page tiers would render the same (no) JD - see fetch_jd_two_tier.
    return { text: (r.text || '').slice(0, d.limits?.max_chars ?? MAX_CHARS), closed: !!r.closed, via: d.id, ...(r.final && { final: true }), ...(r.locations?.length && { locations: r.locations }) };
  } finally { clearTimeout(timer); }
}

// Imported lazily (and injectable, so the fallback is testable without Chromium).
const browserCtx = async url => (await import('./providers/_browser.mjs')).makeBrowserCtx(url);

/**
 * Plain HTTP first; a WAF 403 is retried once inside a real Chromium page.
 * Cloudflare 403s Node's HTTP client on whole platforms (detail/darwinbox.mjs
 * says as much and works unchanged over a browser-transport ctx, which nothing
 * ever supplied), so every posting on those tenants was recorded as blocked.
 * Same escalation bridge.mjs does for "transport": "browser" entries, and
 * Playwright is still only imported on the 403 path.
 */
export async function runWithBrowserFallback(job, detailers, makeCtx = browserCtx) {
  try {
    return await run(job, detailers, makeHttpCtx());
  } catch (err) {
    if (err?.status !== 403) throw err;
    const { ctx, close } = await makeCtx(job.url);
    try {
      return await run(job, detailers, ctx, findDetailer(detailers, job)?.limits?.browser_timeout_ms ?? BROWSER_TIMEOUT_MS);
    } finally {
      await close().catch(() => {});
    }
  }
}

/** Each rule's canary.fixture (a saved response of its last request) through its parser. */
export function parseFixtures(detailers) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = [];
  for (const d of detailers.values()) {
    const cn = d.rule?.canary;
    if (!cn?.fixture) continue;
    try {
      const raw = readFileSync(path.resolve(root, cn.fixture), 'utf8');
      const job = { url: cn.url || '', title: cn.title || '', company: cn.company || '', ats_provider: d.id };
      const body = /\.json$/i.test(cn.fixture) ? JSON.parse(raw) : raw;
      const r = d.parse(body, { job, vars: (d.match && d.match(job)) || {} }) || {};
      out.push({ id: d.id, text: r.text || '', closed: !!r.closed, final: !!r.final });
    } catch (err) {
      out.push({ id: d.id, error: String(err?.message || err) });
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = process.argv[2];
  if (arg === '--validate') {
    try {
      for (const r of loadRules().values()) compileRule(r);
      const d = await loadDetailers();
      const missing = [...loadRules().keys()].filter(id => !d.has(id));
      if (missing.length) throw new Error(`rules without a working detailer: ${missing.join(', ')}`);
      out({ ok: true, rules: loadRules().size });
    } catch (err) {
      process.stdout.write(JSON.stringify({ error: String(err?.message || err) }) + '\n', () => process.exit(1));
    }
  } else try {
    const detailers = await loadDetailers();
    if (arg === '--fixtures') {
      out(parseFixtures(detailers));
    } else if (arg === '--list') {
      out([...detailers.values()].map(d => ({ id: d.id, hosts: d.hosts })));
    } else {
      out(await runWithBrowserFallback(JSON.parse(arg), detailers));
    }
  } catch (err) {
    out({ error: String(err?.message || err) });
  }
}
