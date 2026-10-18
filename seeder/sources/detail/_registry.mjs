// Detail-fetcher registry: every non-underscore .mjs in this folder, then every
// config/jd_rules/*.json rule that has no module of its own (a new site is just a rule
// file; see _rules.mjs). Module contract (default export):
//   { id, hosts: [hostname suffixes], matches(job): boolean,
//     async fetch(job, ctx): { text, closed? } | null }
// `job` = { url, company, ats_provider, title }. `hosts` may also be a named
// export. Shared helpers: ./_text.mjs (htmlToTextFull, joinParts), ctx from
// ../providers/_http.mjs (makeHttpCtx) - throw an Error with .status on HTTP errors.
import { readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const DIR = path.dirname(fileURLToPath(import.meta.url));

export const hostMatches = (url, hosts) => {
  let h;
  try { h = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return hosts.some(s => h === s || h.endsWith('.' + s));
};

/** @returns {Promise<Map<string, object>>} id -> detailer */
export async function loadDetailers(dir = DIR) {
  const out = new Map();
  const failed = new Map();  // module id -> load error, for a plugin rule whose module broke
  for (const file of readdirSync(dir).filter(f => f.endsWith('.mjs') && !f.startsWith('_')).sort()) {
    let mod;
    try { mod = await import(pathToFileURL(path.join(dir, file)).href); }
    catch (err) { console.error(`detail ${file}: failed to load - ${err.message}`); failed.set(file.slice(0, -4), err.message); continue; }
    const d = mod.default;
    if (!d || !d.id || typeof d.fetch !== 'function' || typeof d.matches !== 'function') {
      console.error(`detail ${file}: skipped - default export must be { id, matches, fetch }`);
      continue;
    }
    if (out.has(d.id)) { console.error(`detail ${file}: duplicate id "${d.id}" - keeping first`); continue; }
    out.set(d.id, { ...d, hosts: d.hosts || mod.hosts || [] });
  }
  if (dir === DIR) {
    // A broken rule file throws here on purpose: fetch-detail.mjs then answers {"error"}
    // for every job instead of silently mis-extracting with the rest.
    const { loadRules, ruleDetailer } = await import('./_rules.mjs');
    for (const r of loadRules().values()) {
      if (out.has(r.id)) continue;
      if (r.plugin) throw new Error(`jd_rules/${r.id}.json: "plugin": true but sources/detail/${r.id}.mjs did not load: ${failed.get(r.id) || 'no such module'}`);
      out.set(r.id, ruleDetailer(r.id));
    }
  }
  return out;
}

/** First detailer whose matches(job) is true, or null. */
export function findDetailer(detailers, job) {
  for (const d of detailers.values()) {
    try { if (d.matches(job)) return d; } catch { /* a broken matcher must not block others */ }
  }
  return null;
}
