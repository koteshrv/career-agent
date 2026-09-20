// Bridge between Python (backend/sources/universal_api.py) and the vendored
// career-ops-style provider layer (backend/universal/providers/). Takes one
// full PortalEntry as a JSON argv (not just a bare URL), so a targets.json
// row's explicit `provider`/`api`/vendor-config keys (e.g. `amazon: {...}`,
// `ibm: {...}`) route the same way they would in career-ops's own portals.yml
// — not just entries that happen to be detectable from careers_url alone.
//
// Usage: node bridge.mjs '{"name":"IBM","provider":"ibm","ibm":{"country":"India"}}'
import { loadProviders, resolveProvider } from './providers/_registry.mjs';
import { makeHttpCtx } from './providers/_http.mjs';
import { buildTitleFilter } from './title-keywords.mjs';
import path from 'path';
import { fileURLToPath } from 'url';

// Redirect all internal console.log/warn/error to stderr so they stream to the Python logger
const originalLog = console.log;
console.log = console.error;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  let entry;
  try {
    entry = JSON.parse(process.argv[2] || '');
  } catch {
    originalLog(JSON.stringify({ error: "argv[2] must be a JSON PortalEntry object" }));
    return;
  }
  if (!entry || typeof entry !== 'object') {
    console.log(JSON.stringify({ error: "argv[2] must be a JSON PortalEntry object" }));
    return;
  }

  const providers = await loadProviders(path.join(__dirname, 'providers'));
  const resolved = resolveProvider(entry, providers);

  if (!resolved || !resolved.provider) {
    originalLog(JSON.stringify({ error: resolved?.error || "No provider found" }));
    return;
  }

  const ctx = makeHttpCtx();
  try {
    const detectResult = resolved.provider.detect ? resolved.provider.detect(entry) : null;
    // Remove keywords from the entry so providers pull completely unfiltered!
    const entryWithoutKeywords = { ...entry, keywords: [] };
    const resolvedEntry = detectResult ? { ...entryWithoutKeywords, ...detectResult } : entryWithoutKeywords;
    let jobs = await resolved.provider.fetch(resolvedEntry, ctx);
    
    const rawNetworkCount = jobs.length;
    // Apply career-ops title filtering natively
    if (entry.keywords && entry.keywords.length > 0) {
      const matchTitle = buildTitleFilter({ positive: entry.keywords });
    // Apply career-ops title filtering natively (Level 1: positive + negative keywords)
    const titleFilter = entry.title_filter || {
      positive: entry.positive_keywords || entry.keywords || [],
      negative: entry.negative_keywords || entry.excludes || [],
    };
    if ((titleFilter.positive && titleFilter.positive.length > 0) || (titleFilter.negative && titleFilter.negative.length > 0)) {
      const matchTitle = buildTitleFilter(titleFilter);
      jobs = jobs.filter(j => matchTitle(j.title));
    }
    
    originalLog(JSON.stringify({ provider: resolved.provider.id, jobs, raw_network_count: rawNetworkCount }));
  } catch (err) {
    originalLog(JSON.stringify({ error: err.message }));
  }
}

main();
