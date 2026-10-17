// Shared helpers for career-site PLATFORM detailers (SuccessFactors CSB, Phenom,
// Radancy, Eightfold): one platform, many tenants on their own branded domains.
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { hostMatches } from './_registry.mjs';
import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from '../providers/_http.mjs';

let entries;
/** providers.json entries for one provider id ([] when the file is missing). */
export function providerEntries(provider) {
  if (!entries) {
    try {
      entries = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../providers.json'), 'utf8'));
    } catch { entries = []; }
  }
  return entries.filter(e => e && e.provider === provider);
}

const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };

/** Tenant hostnames for a provider: every url / careers_url / api host in providers.json, plus `extra`. */
export const providerHosts = (provider, extra = []) => [...new Set([
  ...providerEntries(provider).flatMap(e => [e.url, e.careers_url, e.api].map(hostOf)),
  ...extra,
].filter(Boolean))];

/**
 * A platform URL shape on a known tenant host - or on any host the job row says
 * runs this platform (ats_provider), which is also what lets fetcher/jd_fetcher.py
 * spawn the detail tier for a tenant missing from providers.json.
 */
export const onPlatform = (job, id, hosts, re) =>
  re.test(job.url || '') && (hostMatches(job.url, hosts) || job.ats_provider === id);

/** GET a tenant's own public job page as a browser would ask for it. Never follows redirects. */
export const fetchPage = (ctx, url) => fetchTextWithRetry(ctx, url, {
  headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'text/html,application/xhtml+xml' },
  redirect: 'error',
  timeoutMs: 15_000,
}, { retries: 1 });

/**
 * Inner HTML of every element whose opening tag matches `openRe` (matched against
 * the tag's attributes, e.g. /itemprop="description"/), balancing nested tags of
 * the same name. Elements without a close tag are skipped, never guessed.
 */
export function innerHtmlAll(html, openRe) {
  const out = [];
  const re = new RegExp(openRe.source, 'gi');
  let m;
  while ((m = re.exec(html))) {
    const start = html.lastIndexOf('<', m.index);
    const tag = /^<([a-z][a-z0-9]*)/i.exec(html.slice(start, start + 40))?.[1];
    const openEnd = html.indexOf('>', m.index);
    if (!tag || openEnd < 0 || html.lastIndexOf('>', m.index) > start) continue;  // match not inside an open tag
    const t = new RegExp(`<${tag}\\b[^>]*>|</${tag}\\s*>`, 'gi');
    t.lastIndex = openEnd + 1;
    let depth = 1, n;
    while (depth && (n = t.exec(html))) depth += n[0][1] === '/' ? -1 : 1;
    if (depth) continue;
    out.push(html.slice(openEnd + 1, n.index));
    re.lastIndex = n.index;
  }
  return out;
}

/** The JSON object literal starting at the first `{` after `marker`, parsed; null if absent or malformed. */
export function jsonAfter(html, marker) {
  const at = html.indexOf(marker);
  const start = at < 0 ? -1 : html.indexOf('{', at + marker.length);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

/** First schema.org JobPosting in the page's ld+json blocks (top level, array or @graph). */
export function jsonLdJobPosting(html) {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d;
    try { d = JSON.parse(m[1]); } catch { continue; }
    for (const o of [d, ...(Array.isArray(d) ? d : []), ...(Array.isArray(d?.['@graph']) ? d['@graph'] : [])]) {
      const t = o && o['@type'];
      if (t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))) return o;
    }
  }
  return null;
}
