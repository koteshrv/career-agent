// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Homerun provider — adapts Homerun ATS open Atom feeds.
// Feed endpoint:
//   https://feed.homerun.co/<tenant>
// Open Atom XML feed containing full vacancy descriptions, location names, and employment types.

import { fetchTextWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const TENANT_RE = /^[a-z0-9][a-z0-9-]*$/i;
const FEED_BASE = 'https://feed.homerun.co';

export function assertHomerunUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`homerun: forbidden url protocol/port: ${url}`);
  if (u.hostname.toLowerCase() !== 'feed.homerun.co') {
    throw new Error(`homerun: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves tenant slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveHomerunTenant(entry) {
  if (entry?.homerun?.tenant && TENANT_RE.test(String(entry.homerun.tenant))) {
    return String(entry.homerun.tenant).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && TENANT_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host === 'feed.homerun.co') {
        const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
        if (TENANT_RE.test(seg)) return seg.toLowerCase();
      }
      if (host.endsWith('.homerun.co')) {
        const sub = host.replace(/\.homerun\.co$/, '');
        if (TENANT_RE.test(sub)) return sub.toLowerCase();
      }
    } catch {}
  }
  return null;
}

function mapEmploymentType(type) {
  if (!type) return undefined;
  const s = String(type).toLowerCase();
  if (s.includes('full')) return 'full_time';
  if (s.includes('part')) return 'part_time';
  if (s.includes('contract') || s.includes('freelance') || s.includes('tijdelijk') || s.includes('bepaalde')) return 'contract';
  if (s.includes('intern') || s.includes('stage') || s.includes('trainee')) return 'internship';
  return undefined;
}

/**
 * Parses Atom XML feed into Job objects.
 * @param {string} xml
 * @param {string} company
 * @param {string} tenant
 * @returns {import('./_types.js').Job[]}
 */
export function parseHomerunFeed(xml, company, tenant) {
  if (typeof xml !== 'string' || !xml) return [];
  const jobs = [];
  const seen = new Set();

  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let em;
  while ((em = entryRe.exec(xml))) {
    const block = em[1];
    const idMatch = /<id\b[^>]*>([\s\S]*?)<\/id>/i.exec(block);
    const id = idMatch ? idMatch[1].trim() : '';

    const titleMatch = /<title\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(block);
    const title = titleMatch ? decodeEntities(titleMatch[1].trim()) : '';
    if (!title) continue;

    let url = /<link\b[^>]*\brel=["']alternate["'][^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1]
           || /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']alternate["']/i.exec(block)?.[1]
           || '';

    if (!url && id) {
      url = `https://${tenant}.homerun.co/${id}`;
    }
    if (!url) continue;

    const dedupKey = id || url;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const descMatch = /<description\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i.exec(block);
    const contentMatch = /<content\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content>/i.exec(block);
    const rawDesc = descMatch ? descMatch[1] : (contentMatch ? contentMatch[1] : '');
    const description = rawDesc ? htmlToText(rawDesc) : '';

    const locMatch = /<location\b[^>]*>[\s\S]*?<name\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/i.exec(block);
    const location = locMatch ? decodeEntities(locMatch[1].trim()) : '';

    const typeMatch = /<type\b[^>]*>[\s\S]*?<name\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/i.exec(block);
    const type = typeMatch ? typeMatch[1].trim() : '';

    const updatedMatch = /<updated\b[^>]*>([\s\S]*?)<\/updated>/i.exec(block);
    let postedAt;
    if (updatedMatch) {
      const ts = Date.parse(updatedMatch[1].trim());
      if (!Number.isNaN(ts)) postedAt = ts;
    }

    const isRemote = /remote/i.test(location) || /telecommute/i.test(location);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location,
    };

    if (description) job.description = description;
    if (postedAt) job.postedAt = postedAt;
    const empType = mapEmploymentType(type);
    if (empType) job.employment_type = empType;
    if (isRemote) job.work_model = 'remote';

    jobs.push(job);
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'homerun',

  detect(entry) {
    const tenant = resolveHomerunTenant(entry);
    if (!tenant) return null;
    return { url: `${FEED_BASE}/${tenant}` };
  },

  async fetch(entry, ctx) {
    const tenant = resolveHomerunTenant(entry);
    if (!tenant) {
      throw new Error(`homerun: cannot derive tenant for ${entry.name} — provide board "<tenant>" or careers_url matching feed.homerun.co/<tenant>`);
    }

    const feedUrl = assertHomerunUrl(`${FEED_BASE}/${tenant}`);
    const xml = await fetchTextWithRetry(ctx, feedUrl, {
      headers: { accept: 'application/atom+xml, application/xml, text/xml' },
      redirect: 'error',
    });

    return parseHomerunFeed(xml, entry.name, tenant);
  },
};
