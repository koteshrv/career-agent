// Bridge between Python (backend/services/universal_api.py) and the Node provider layer.
// Takes one full PortalEntry as a JSON argv (not just a bare URL), so explicit
// `provider`/`api`/vendor-config keys (e.g. `amazon: {...}`, `ibm: {...}`) route
// correctly according to provider configuration.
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

  // providers.json uses `company`/`url`; providers read `name`/`careers_url`.
  // universal_api.py maps these before calling us — do it here too so every
  // caller (health check, manual runs) gets the same entry.
  if (!entry.name && entry.company) entry.name = entry.company;
  if (!entry.careers_url && entry.url) entry.careers_url = entry.url;

  const providers = await loadProviders(path.join(__dirname, 'providers'));
  const resolved = resolveProvider(entry, providers);

  if (!resolved || !resolved.provider) {
    originalLog(JSON.stringify({ error: resolved?.error || "No provider found" }));
    return;
  }

  // `"transport": "browser"` runs the provider's requests inside a real
  // Chromium page (see providers/_browser.mjs) for boards whose WAF refuses a
  // bare HTTP client. Imported lazily so plain entries never load Playwright.
  let ctx = makeHttpCtx();
  let closeBrowser = async () => {};
  try {
    if (entry.transport === 'browser') {
      const { makeBrowserCtx } = await import('./providers/_browser.mjs');
      ({ ctx, close: closeBrowser } = await makeBrowserCtx(entry.browser_url || entry.careers_url));
    }
    const detectResult = resolved.provider.detect ? resolved.provider.detect(entry) : null;
    // Remove keywords from the entry so providers pull completely unfiltered!
    const entryWithoutKeywords = { ...entry, keywords: [] };
    const resolvedEntry = detectResult ? { ...entryWithoutKeywords, ...detectResult } : entryWithoutKeywords;
    let jobs = await resolved.provider.fetch(resolvedEntry, ctx);
    
    const rawNetworkCount = jobs.length;
    // Apply title filtering natively (Level 1: positive + negative keywords)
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
  } finally {
    await closeBrowser();
  }
}

main();
