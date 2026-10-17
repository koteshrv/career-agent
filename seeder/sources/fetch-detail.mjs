// CLI: node sources/fetch-detail.mjs '<job json>'  -> {"text","closed","via"[,"final"]} | {"none":true} | {"error":"..."}
//      node sources/fetch-detail.mjs --list         -> [{"id","hosts":[...]}]
// Always exits 0; the Python caller treats {"error"} like {"none"}.
import { loadDetailers, findDetailer } from './detail/_registry.mjs';
import { makeHttpCtx } from './providers/_http.mjs';

const TIMEOUT_MS = 20_000;
const BROWSER_TIMEOUT_MS = 25_000;  // launch + page load + the request; stays inside Python's DETAIL_FETCH_TIMEOUT
const MAX_CHARS = 60_000;

const out = obj => process.stdout.write(JSON.stringify(obj) + '\n', () => process.exit(0));

export async function run(job, detailers, ctx, timeoutMs = TIMEOUT_MS) {
  const d = findDetailer(detailers, job);
  if (!d) return { none: true };
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs); });
  try {
    const r = await Promise.race([d.fetch(job, ctx), timeout]);
    if (!r || (!r.text && !r.closed && !r.final)) return { none: true };
    // final: this is everything the platform publishes for the posting, so the
    // page tiers would render the same (no) JD - see fetch_jd_two_tier.
    return { text: (r.text || '').slice(0, MAX_CHARS), closed: !!r.closed, via: d.id, ...(r.final && { final: true }) };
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
      return await run(job, detailers, ctx, BROWSER_TIMEOUT_MS);
    } finally {
      await close().catch(() => {});
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const arg = process.argv[2];
    const detailers = await loadDetailers();
    if (arg === '--list') {
      out([...detailers.values()].map(d => ({ id: d.id, hosts: d.hosts })));
    } else {
      out(await runWithBrowserFallback(JSON.parse(arg), detailers));
    }
  } catch (err) {
    out({ error: String(err?.message || err) });
  }
}
