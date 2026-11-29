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

/**
 * What the source said it holds, from the tags a provider put on its result
 * (providers/_slicing.mjs report()); a `complete` provider's single response
 * is the whole board. truncated: the provider says so, or it got < 95%.
 */
export function completeness(provider, jobs) {
  const total = typeof jobs.total_reported === 'number' ? jobs.total_reported
    : provider.complete ? jobs.length : null;
  const truncated = Boolean(jobs.truncated || jobs.workdayTruncated)
    || (total !== null && jobs.length < total * 0.95);
  return { total_reported: total, truncated, ...(jobs.slices != null ? { slices: jobs.slices } : {}), ...(jobs.country_filter ? { country_filter: jobs.country_filter } : {}) };
}

// A failed board must not look like an empty one: callers read stdout as
// `{jobs}` and treated `{"error"}` as zero jobs. Exit non-zero and say why on
// stderr (runner.py / pull scripts surface stderr when returncode != 0).
function fail(message) {
  originalLog(JSON.stringify({ error: message }));
  console.error(message);
  process.exitCode = 1;
}

async function main() {
  let entry;
  try {
    entry = JSON.parse(process.argv[2] || '');
  } catch {
    fail("argv[2] must be a JSON PortalEntry object");
    return;
  }
  if (!entry || typeof entry !== 'object') {
    fail("argv[2] must be a JSON PortalEntry object");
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
    fail(resolved?.error || "No provider found");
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
    // SEEDER_LISTING_BUDGET_MS raises the providers' own wall-clock budgets
    // (oraclecloud, eightfold PCSX) for a caller with a longer timeout.
    const budgetMs = Number(process.env.SEEDER_LISTING_BUDGET_MS);
    if (budgetMs > 0) ctx.budgetMs = budgetMs;
    let jobs = await resolved.provider.fetch(resolvedEntry, ctx);

    const rawNetworkCount = jobs.length;
    const coverage = completeness(resolved.provider, jobs);
    // Apply title filtering natively (Level 1: positive + negative keywords)
    const titleFilter = entry.title_filter || {
      positive: entry.positive_keywords || entry.keywords || [],
      negative: entry.negative_keywords || entry.excludes || [],
    };
    if ((titleFilter.positive && titleFilter.positive.length > 0) || (titleFilter.negative && titleFilter.negative.length > 0)) {
      const matchTitle = buildTitleFilter(titleFilter);
      jobs = jobs.filter(j => matchTitle(j.title));
    }
    
    originalLog(JSON.stringify({ provider: resolved.provider.id, jobs, raw_network_count: rawNetworkCount, ...coverage }));
  } catch (err) {
    fail(err.message);
  } finally {
    await closeBrowser();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
