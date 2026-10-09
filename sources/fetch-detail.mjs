// CLI: node sources/fetch-detail.mjs '<job json>'  -> {"text","closed","via"} | {"none":true} | {"error":"..."}
//      node sources/fetch-detail.mjs --list         -> [{"id","hosts":[...]}]
// Always exits 0; the Python caller treats {"error"} like {"none"}.
import { loadDetailers, findDetailer } from './detail/_registry.mjs';
import { makeHttpCtx } from './providers/_http.mjs';

const TIMEOUT_MS = 20_000;
const MAX_CHARS = 60_000;

const out = obj => process.stdout.write(JSON.stringify(obj) + '\n', () => process.exit(0));

export async function run(job, detailers, ctx, timeoutMs = TIMEOUT_MS) {
  const d = findDetailer(detailers, job);
  if (!d) return { none: true };
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs); });
  try {
    const r = await Promise.race([d.fetch(job, ctx), timeout]);
    if (!r || (!r.text && !r.closed)) return { none: true };
    return { text: (r.text || '').slice(0, MAX_CHARS), closed: !!r.closed, via: d.id };
  } finally { clearTimeout(timer); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const arg = process.argv[2];
    const detailers = await loadDetailers();
    if (arg === '--list') {
      out([...detailers.values()].map(d => ({ id: d.id, hosts: d.hosts })));
    } else {
      out(await run(JSON.parse(arg), detailers, makeHttpCtx()));
    }
  } catch (err) {
    out({ error: String(err?.message || err) });
  }
}
