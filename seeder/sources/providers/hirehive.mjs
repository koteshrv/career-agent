// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HireHive provider — adapts HireHive ATS public jobs API.
// Public endpoint:
//   https://<tenant>.hirehive.com/api/v2/jobs?page=<page>&page_size=100
// Keyless REST returning full inline descriptions and compensation tiers.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const TENANT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const INTER_REQUEST_DELAY_MS = 300;

export function assertHireHiveUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`hirehive: forbidden url protocol/port: ${url}`);
  if (!u.hostname.toLowerCase().endsWith('.hirehive.com')) {
    throw new Error(`hirehive: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves tenant slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveHireHiveTenant(entry) {
  if (entry?.hirehive?.tenant && TENANT_RE.test(String(entry.hirehive.tenant))) {
    return String(entry.hirehive.tenant).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && TENANT_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host.endsWith('.hirehive.com')) {
        const sub = host.replace(/\.hirehive\.com$/, '');
        if (TENANT_RE.test(sub)) return sub;
      }
    } catch {}
  }
  return null;
}

const EMPLOYMENT_MAP = {
  FullTime: 'full_time',
  PartTime: 'part_time',
  Contract: 'contract',
  Temporary: 'contract',
  Freelance: 'contract',
  Internship: 'internship',
  Fellowship: 'fellowship',
};

const SENIORITY_MAP = {
  EntryLevel: 'junior',
  MidLevel: 'mid',
  Senior: 'senior',
};

/**
 * Parses a single HireHive job item.
 * @param {any} item
 * @param {string} tenant
 * @param {string} fallbackCompany
 * @returns {import('./_types.js').Job | null}
 */
export function parseHireHiveItem(item, tenant, fallbackCompany) {
  if (!item || !item.id || !item.title) return null;
  const id = String(item.id).trim();
  const title = decodeEntities(String(item.title).trim());
  if (!id || !title) return null;

  let url = typeof item.hosted_url === 'string' ? item.hosted_url.trim() : '';
  if (!url || !url.startsWith('https://')) {
    url = `https://${tenant}.hirehive.com/job/${id}`;
  }

  const locParts = [item.location, item.state_code, item.country?.name].filter(Boolean);
  const location = locParts.map(s => decodeEntities(String(s).trim())).join(', ');

  let description = '';
  if (item.description?.html) {
    description = htmlToText(item.description.html);
  } else if (item.description?.text) {
    description = String(item.description.text).trim();
  }

  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url,
    company: fallbackCompany,
    location,
  };

  if (description) job.description = description;

  const rawType = item.type?.type;
  if (rawType && EMPLOYMENT_MAP[rawType]) {
    job.employment_type = EMPLOYMENT_MAP[rawType];
  }

  const rawExp = item.experience?.type;
  if (rawExp && SENIORITY_MAP[rawExp]) {
    job.seniority = SENIORITY_MAP[rawExp];
  }

  if (item.published_date) {
    const ts = Date.parse(item.published_date);
    if (!Number.isNaN(ts)) job.postedAt = ts;
  }

  // Compensation
  if (Array.isArray(item.compensation_tiers)) {
    for (const tier of item.compensation_tiers) {
      if (typeof tier.min_value === 'number' && tier.min_value > 0) {
        job.salary_min = tier.min_value;
      }
      if (typeof tier.max_value === 'number' && tier.max_value > 0) {
        job.salary_max = tier.max_value;
      }
      if (tier.currency_code) {
        job.salary_currency = String(tier.currency_code).toUpperCase();
      }
      if (tier.interval) {
        job.salary_interval = String(tier.interval).toLowerCase();
      }
      if (job.salary_min !== undefined || job.salary_max !== undefined) break;
    }
  }

  return job;
}

/** @type {Provider} */
export default {
  id: 'hirehive',

  detect(entry) {
    const tenant = resolveHireHiveTenant(entry);
    if (!tenant) return null;
    return { url: `https://${tenant}.hirehive.com/api/v2/jobs` };
  },

  async fetch(entry, ctx) {
    const tenant = resolveHireHiveTenant(entry);
    if (!tenant) {
      throw new Error(`hirehive: cannot derive tenant for ${entry.name} — provide board "<tenant>" or careers_url matching https://<tenant>.hirehive.com`);
    }

    const allJobs = [];
    const seenIds = new Set();
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;

    for (let page = 1; page <= ctxCap; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const listUrl = assertHireHiveUrl(`https://${tenant}.hirehive.com/api/v2/jobs?page=${page}&page_size=${PAGE_SIZE}`);
      const resp = await fetchJsonWithRetry(ctx, listUrl, {
        headers: { accept: 'application/json' },
        redirect: 'error',
      });

      const items = Array.isArray(resp?.items) ? resp.items : [];
      for (const item of items) {
        const job = parseHireHiveItem(item, tenant, entry.name);
        if (job && !seenIds.has(job.url)) {
          seenIds.add(job.url);
          allJobs.push(job);
        }
      }

      const hasNext = resp?.meta?.has_next_page;
      const total = typeof resp?.meta?.total_items === 'number' ? resp.meta.total_items : null;
      if (!hasNext || (total !== null && allJobs.length >= total) || items.length === 0) {
        break;
      }
    }

    return allJobs;
  },
};
