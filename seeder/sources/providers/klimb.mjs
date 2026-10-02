// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Klimb provider — the server-rendered openings list at
// `https://joblist.klimb.io/<slug>` (one HTML page with every opening, no
// pagination, no auth). One module for all tenants: the slug is the first path
// segment of `careers_url` on joblist.klimb.io / jobs.klimb.io, or
// `klimb: { slug }` with an explicit `provider: klimb` for a company that only
// embeds the board on its own site.
//
// The list carries only a one-line teaser, so no description is returned.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const LIST_ORIGIN = 'https://joblist.klimb.io';
const JOB_ORIGIN = 'https://jobs.klimb.io';
const HOSTS = new Set(['joblist.klimb.io', 'jobs.klimb.io']);
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Board slug from `klimb.slug` or a klimb.io URL; null when neither is usable. */
export function resolveSlug(entry) {
  const explicit = entry?.klimb?.slug;
  if (typeof explicit === 'string' && SLUG_RE.test(explicit)) return explicit;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return null;
    const seg = u.pathname.split('/').filter(Boolean)[0] || '';
    return SLUG_RE.test(seg) ? seg : null;
  } catch {
    return null;
  }
}

/**
 * Parse the list page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @param {string} slug
 * @returns {import('./_types.js').Job[]}
 */
export function parseKlimbPage(html, company, slug) {
  const page = String(html ?? '');
  if (!page.trim()) return [];
  // Each opening starts at the wrapper carrying data-template-department.
  const blocks = page.split(/<div\b[^>]*?\bdata-template-department=/).slice(1);
  if (blocks.length === 0 && !/job-list-box|idPos|openings/i.test(page)) {
    throw new Error('klimb: opening markup not found (no data-template-department rows)');
  }
  const jobs = [];
  const seen = new Set();
  for (const block of blocks) {
    const title = block.match(/<div\b[^>]*class="[^"]*\brole-new\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const idm = block.match(/redirectToPage\(\s*'\/[^'/]+\/([0-9a-fA-F]{24})(?:\?|\/|')/);
    if (!title || !idm || !text(title[1])) continue;
    const id = safeEncodeURIComponent(idm[1]);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const loc = block.match(/data-template-locaName="([^"]*)"/);
    jobs.push({
      title: text(title[1]),
      url: `${JOB_ORIGIN}/${slug}/${id}`,
      company,
      location: loc ? text(loc[1]) : '',
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'klimb',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `${LIST_ORIGIN}/${slug}` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`klimb: cannot derive the board slug for ${entry.name} — set careers_url to https://joblist.klimb.io/<slug> or klimb.slug`);
    const html = await fetchTextWithRetry(ctx, `${LIST_ORIGIN}/${encodeURIComponent(slug)}`, { redirect: 'error' });
    return parseKlimbPage(html, entry.name, slug);
  },
};
