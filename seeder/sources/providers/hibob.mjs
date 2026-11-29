// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HiBob provider — adapts HiBob ("Bob") careers API.
// Endpoint:
//   https://<tenant>.careers.hibob.com/api/job-ad
// Requires Referer header naming that tenant's careers page (https://<tenant>.careers.hibob.com/jobs).
// Keyless GET returning complete job ads with inline multi-section HTML descriptions.

import { fetchJsonWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const TENANT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function assertHiBobUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`hibob: forbidden url protocol/port: ${url}`);
  if (!u.hostname.toLowerCase().endsWith('.careers.hibob.com')) {
    throw new Error(`hibob: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves tenant slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveHiBobTenant(entry) {
  if (entry?.hibob?.tenant && TENANT_RE.test(String(entry.hibob.tenant))) {
    return String(entry.hibob.tenant).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && TENANT_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host.endsWith('.careers.hibob.com')) {
        const sub = host.replace(/\.careers\.hibob\.com$/, '');
        if (TENANT_RE.test(sub)) return sub;
      }
    } catch {}
  }
  return null;
}

export function formatHiBobDescription(ad) {
  const sections = [
    { heading: '', body: ad.description },
    { heading: 'Responsibilities', body: ad.responsibilities },
    { heading: 'Requirements', body: ad.requirements },
    { heading: 'Benefits', body: ad.benefits },
  ];

  const parts = [];
  for (const s of sections) {
    if (!s.body || !String(s.body).trim()) continue;
    const text = htmlToText(s.body);
    if (!text) continue;
    if (s.heading) {
      parts.push(`### ${s.heading}\n${text}`);
    } else {
      parts.push(text);
    }
  }

  return parts.join('\n\n');
}

function mapWorkspaceType(type) {
  if (!type) return undefined;
  const s = String(type).toLowerCase();
  if (s.includes('remote')) return 'remote';
  if (s.includes('hybrid')) return 'hybrid';
  if (s.includes('site') || s.includes('office')) return 'onsite';
  return undefined;
}

/**
 * Parses HiBob job ad item.
 * @param {any} ad
 * @param {string} tenant
 * @param {string} company
 * @returns {import('./_types.js').Job | null}
 */
export function parseHiBobAd(ad, tenant, company) {
  if (!ad || !ad.id) return null;
  const id = String(ad.id).trim();
  const title = typeof ad.title === 'string' ? decodeEntities(ad.title).trim() : '';
  if (!id || !title) return null;

  const locParts = [ad.site, ad.country].filter(Boolean);
  const location = locParts.map(s => decodeEntities(String(s).trim())).join(', ');

  const description = formatHiBobDescription(ad);
  const workModel = mapWorkspaceType(ad.workspaceType);

  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url: `https://${tenant}.careers.hibob.com/jobs/${id}`,
    company,
    location,
  };

  if (description) job.description = description;
  if (workModel) job.work_model = workModel;

  if (ad.publishedAt) {
    const ts = Date.parse(ad.publishedAt);
    if (!Number.isNaN(ts)) job.postedAt = ts;
  }

  if (typeof ad.payTransparencyMinSalary === 'number' && ad.payTransparencyMinSalary > 0) {
    job.salary_min = ad.payTransparencyMinSalary;
  }
  if (typeof ad.payTransparencyMaxSalary === 'number' && ad.payTransparencyMaxSalary > 0) {
    job.salary_max = ad.payTransparencyMaxSalary;
  }
  if (ad.payTransparencySalaryCurrency) {
    job.salary_currency = String(ad.payTransparencySalaryCurrency).toUpperCase();
  }
  if (ad.payTransparencySalaryPayPeriod) {
    job.salary_interval = String(ad.payTransparencySalaryPayPeriod).toLowerCase();
  }

  return job;
}

/** @type {Provider} */
export default {
  id: 'hibob',

  detect(entry) {
    const tenant = resolveHiBobTenant(entry);
    if (!tenant) return null;
    return { url: `https://${tenant}.careers.hibob.com/jobs` };
  },

  async fetch(entry, ctx) {
    const tenant = resolveHiBobTenant(entry);
    if (!tenant) {
      throw new Error(`hibob: cannot derive tenant for ${entry.name} — provide board "<tenant>" or careers_url matching https://<tenant>.careers.hibob.com`);
    }

    const apiUrl = assertHiBobUrl(`https://${tenant}.careers.hibob.com/api/job-ad`);
    const resp = await fetchJsonWithRetry(ctx, apiUrl, {
      headers: {
        Referer: `https://${tenant}.careers.hibob.com/jobs`,
        accept: 'application/json',
      },
      redirect: 'error',
    });

    const ads = Array.isArray(resp?.jobAdDetails) ? resp.jobAdDetails : [];
    const jobs = [];
    const seen = new Set();

    for (const ad of ads) {
      const job = parseHiBobAd(ad, tenant, entry.name);
      if (job && !seen.has(job.url)) {
        seen.add(job.url);
        jobs.push(job);
      }
    }

    return jobs;
  },
};
