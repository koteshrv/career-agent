// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Hacker News "Ask HN: Who is hiring?" provider — no auth required.
//
// Algorithm:
//   1. Find the current monthly hiring thread via the Algolia HN search API,
//      filtered to stories posted by the "whoishiring" account
//      (tags=story,author_whoishiring) rather than a free-text query.
//   2. Fetch the thread's item from the Algolia items API; top-level `children`
//      are individual job posts left as top-level comments.
//   3. Parse each comment: the first non-empty line is treated as the title/header
//      (many follow "Company | Role | Location | URL" but this is free-form, so
//      we extract defensively — a URL is pulled out wherever it appears; the
//      first line becomes the title; company/location are left empty when the
//      format doesn't match the pipe-delimited convention).
//
// Wire in via a `job_boards:` entry with `provider: hackernews`.
//
// NOTE: a free-text query ("Ask HN Who is hiring") against search_by_date used
// to be the lookup here, but Algolia's free-text ranking can surface an
// unrelated recent story that merely contains those words in its body — once
// enough time passes since the monthly thread posted, a newer "Tell HN: ..."
// post can outrank it in the top 5 date-sorted hits, and every one of them
// fails the title regex below, so the provider throws "thread not found" even
// though the actual thread is sitting a few pages back. Filtering by the
// `whoishiring` account's own tag returns only its threads, so ordering by
// date always surfaces the latest real one first.
const SEARCH_URL =
  'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5';

/** @param {string} id */
function itemUrl(id) {
  return `https://hn.algolia.com/api/v1/items/${id}`;
}

/**
 * Scan raw text for the first absolute http/https URL. Returns '' if none found.
 * @param {string} text
 */
function extractUrl(text) {
  const urls = (text.match(/https?:\/\/[^\s<>"')]+/g) || []).map(u => u.replace(/[.,;!?)]+$/, ''));
  // Posts often cite press/blog/GitHub links before the apply link; prefer a
  // careers-looking URL, else the first one.
  return urls.find(u => /career|jobs?\b|apply|greenhouse|lever\.co|ashbyhq|workable|grnh\.se|workday|smartrecruiters|dover\.com|join\./i.test(u)) || urls[0] || '';
}

// Shared decoder instead of a local map (#2487, #2921). The local ENTITY_RE
// was a literal alternation of seven forms, so it decoded &#39; but left every
// OTHER numeric entity (&#8211;, &#232;, &#x2013;) and every other named one
// (&uuml;, &eacute;) sitting in the title — where an undecoded entity does not
// just look wrong, it fails the user's title_filter and the posting is dropped.
import { decodeEntities } from './_html-entities.mjs';

// Header-segment classifiers for the pipe convention.
const ROLE_RE = /\b(engineers?|engineering|developers?|designers?|managers?|scientists?|analysts?|architects?|devops|sre|swe|researchers?|programmers?|administrators?|specialists?|consultants?|recruiters?|writers?|directors?|leads?|head of|vp|cto|cfo|coo|founders?|interns?|internship|marketer|marketing|sales|accountants?|counsel|officers?)\b/i;
// Employment type / pay / flags that are neither a role nor a location.
const META_RE = /^(full[- ]?time|part[- ]?time|contract(or)?|freelance|interns?(hips?)?|visa|h-?1b|equity|salary|paid|hiring|remote ok|\$|€|£|₹)|[$€£₹]\s?\d|\d+\s?[kK]\b|\bequity\b|\bvisa\b|\bfull[- ]?time\b|\bpart[- ]?time\b/i;
const URL_RE = /^(https?:\/\/|www\.)|\bhttps?:\/\//i;

/** Drop "(https://…)" / "(YC S21)" / "(Series B)" annotations from a company segment. */
function cleanCompany(s) {
  return s
    .replace(/\((?:[^)]*https?:\/\/[^)]*|\s*(?:YC|Y Combinator|Series|Seed|Pre-?seed|backed)\b[^)]*)\)/gi, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Parse a single HN comment text into a normalized job object.
 * The canonical format is "Company | Role | Location | URL" on the first line,
 * but posts are free-form — we only guarantee title (first line) and url (first
 * URL found anywhere in the text). company and location are extracted from the
 * pipe-delimited header when present; left empty otherwise.
 *
 * Exported for unit testing.
 *
 * @param {string} text  Raw comment text (may contain HTML; tags are stripped).
 * @param {string} threadUrl  Fallback url (the HN thread) if no URL in comment.
 * @returns {{ title: string, url: string, company: string, location: string } | null}
 *   null when the comment is empty, deleted, or carries no usable title.
 */
export function parseHnComment(text, threadUrl = '') {
  if (!text || typeof text !== 'string') return null;

  // Strip HTML. Anchors: keep the href value in place so URL extraction works.
  // Block-level tags (<p>, <br>, <div>, <li>, headings) become newlines so that
  // body paragraphs never bleed into the first header line after the join.
  const plain = decodeEntities(text
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>.*?<\/a>/gi, (_, href) => href)
    .replace(/<\/?(?:p|br|div|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Split into lines; first non-blank line is the header.
  const lines = plain.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  // Only the pipe convention ("Company | Role | Location | ...") is parsed.
  // Free-form first lines (job-seekers, meta chatter such as "there used to be
  // 800+ posts here", "Okta (Auth0)") yield no reliable company/role, and a
  // wrong guess pollutes the job feed, so those comments are dropped.
  const parts = lines[0].split('|').map(p => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;

  let company = cleanCompany(parts[0]);
  // "Senior Python Backend Engineer | REMOTE | ..." — first segment is a role.
  const firstIsRole = ROLE_RE.test(company);
  if (firstIsRole) company = '';

  const roles = [];
  const where = [];
  for (const p of parts.slice(1)) {
    if (URL_RE.test(p)) continue;
    if (ROLE_RE.test(p)) roles.push(p);
    else if (!META_RE.test(p)) where.push(p);
  }
  // No role in the header → no honest title. Drop rather than invent one.
  if (roles.length === 0 && firstIsRole) roles.push(parts[0]);
  if (roles.length === 0) return null;

  const title = roles.join('; ').slice(0, 200);
  const location = where.slice(0, 2).join(', ').slice(0, 120);

  // Find first URL anywhere in the full text.
  const url = extractUrl(plain) || threadUrl;
  if (!url) return null;

  return { title, url, company, location };
}

/**
 * Find the objectID of the latest "Ask HN: Who is hiring?" story.
 * Returns null when the search yields no matching hits.
 * @param {unknown} data  Parsed Algolia search response.
 */
export function resolveLatestThreadId(data) {
  if (!data || typeof data !== 'object') return null;
  const hits = /** @type {any} */ (data).hits;
  if (!Array.isArray(hits) || hits.length === 0) return null;

  // Algolia search_by_date returns newest first; find the first hit whose title
  // matches the monthly thread pattern (case-insensitive).
  const RE = /ask\s+hn[:\s]+who\s+is\s+hiring/i;
  for (const hit of hits) {
    if (hit && typeof hit.objectID === 'string' && typeof hit.title === 'string') {
      if (RE.test(hit.title)) return hit.objectID;
    }
  }
  return null;
}

/** "careers.reef.pl" → "reef"; '' for HN permalinks and generic hosts. */
function hostLabel(url) {
  try {
    const labels = new URL(url).hostname.replace(/^www\./, '').split('.');
    const l = labels.length > 2 && labels[labels.length - 2].length <= 3 ? labels[labels.length - 3] : labels[labels.length - 2];
    return !l || /^(ycombinator|greenhouse|lever|ashbyhq|workable|linkedin|notion|google|twitter|x)$/.test(l) ? '' : l;
  } catch { return ''; }
}

/** @type {Provider} */
export default {
  id: 'hackernews',

  async fetch(entry, ctx) {
    // Step 1: Find the latest "Who is hiring?" story id.
    const searchData = await ctx.fetchJson(SEARCH_URL, { redirect: 'error' });
    const threadId = resolveLatestThreadId(searchData);
    if (!threadId) {
      throw new Error('hackernews: could not find "Ask HN: Who is hiring?" thread in search results');
    }

    const threadHnUrl = `https://news.ycombinator.com/item?id=${threadId}`;

    // Step 2: Fetch the thread item (children = top-level job comments).
    const item = await ctx.fetchJson(itemUrl(threadId), { redirect: 'error' });
    if (!item || typeof item !== 'object') {
      throw new Error(`hackernews: unexpected item response for thread ${threadId}`);
    }

    const children = /** @type {any} */ (item).children;
    if (!Array.isArray(children)) return [];

    // Step 3: Parse each comment.
    const jobs = [];
    for (const child of children) {
      // Skip deleted / dead / empty comments.
      if (!child || child.deleted || child.dead) continue;
      const text = typeof child.text === 'string' ? child.text : '';
      if (!text.trim()) continue;

      const parsed = parseHnComment(text, `https://news.ycombinator.com/item?id=${child.id}`);
      if (!parsed) continue;

      jobs.push({
        title: parsed.title,
        url: parsed.url,
        company: parsed.company || hostLabel(parsed.url) || (entry.name || 'HN Hiring'),
        location: parsed.location,
        // Algolia returns created_at as ISO string.
        ...(child.created_at
          ? { postedAt: Date.parse(child.created_at) || undefined }
          : {}),
      });
    }

    return jobs;
  },
};
