/**
 * LinkedIn and Naukri job pages: the stable job id and what the side panel reads off the page the user has open.
 * Ported from career-agent/chrome-extension (lib.js, content_script.js). Pure DOM reads, no chrome.* calls.
 */
import type { BoardJob } from './ai-client';

/** Stable id + canonical URL for the job a LinkedIn / Naukri page shows, or null when the page is not one job. */
export function jobKey(href: string): { id: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (/(^|\.)linkedin\.com$/.test(u.hostname)) {
    const id = u.searchParams.get('currentJobId') || (u.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/) || [])[1];
    return id && /^\d+$/.test(id) ? { id: `linkedin:${id}`, url: `https://www.linkedin.com/jobs/view/${id}/` } : null;
  }
  if (/(^|\.)naukri\.com$/.test(u.hostname)) {
    const id = (u.pathname.match(/^\/job-listings-[^/]*?-(\d{6,})\/?$/) || [])[1];
    return id ? { id: `naukri:${id}`, url: `https://www.naukri.com${u.pathname.replace(/\/$/, '')}` } : null;
  }
  return null;
}

export interface Site {
  name: 'linkedin' | 'naukri';
  title: string[];
  company: string[];
  description: string[];
}

export const SITES: Record<Site['name'], Site> = {
  linkedin: {
    name: 'linkedin',
    title: ['.job-details-jobs-unified-top-card__job-title h1', '.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
    company: ['.job-details-jobs-unified-top-card__company-name a', '.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name a', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
    description: ['.jobs-description__content', '.jobs-description-content__text', '#job-details', '.jobs-description', '.description__text'],
  },
  naukri: {
    name: 'naukri',
    title: ['[class*="jd-header-title"]', 'h1'],
    company: ['[class*="jd-header-comp-name"] a', '[class*="jd-header-comp-name"]'],
    description: ['[class*="job-desc-container"]', '[class*="dang-inner-html"]', '.job-desc'],
  },
};

export const siteFor = (hostname: string): Site => (hostname.endsWith('naukri.com') ? SITES.naukri : SITES.linkedin);

const text = (el: Element | null) => ((el as HTMLElement | null)?.innerText ?? el?.textContent ?? '').trim();

function firstText(doc: Document, selectors: string[]): string {
  for (const sel of selectors) {
    const t = text(doc.querySelector(sel));
    if (t) return t;
  }
  return '';
}

/** The text under an "About the job" heading (LinkedIn): the nearest container around it that holds a real description. */
function aboutTheJob(doc: Document): string {
  const h = [...doc.querySelectorAll<HTMLElement>('h1,h2,h3,h4,p,span')].find((e) => /^about the job$/i.test(text(e)));
  for (let el = h?.parentElement ?? null, i = 0; el && i < 5; el = el.parentElement, i++) {
    const t = text(el).replace(/^about the job\s*/i, '');
    if (t.length > 300) return t;
  }
  return '';
}

/** The posting on screen, or null without a job id or before its description has rendered. */
export function readBoardJob(href: string, doc: Document): BoardJob | null {
  const key = jobKey(href);
  if (!key) return null;
  const site = siteFor(new URL(href).hostname);
  const description = (firstText(doc, site.description) || aboutTheJob(doc)).slice(0, 20_000);
  if (!description) return null;
  // LinkedIn's class names are hashed now: the tab title ("Job | Company | LinkedIn") is the stable source.
  const [tTitle, tCompany] = doc.title.split(' | ');
  return { ...key, title: (firstText(doc, site.title) || tTitle || '').slice(0, 300), company: (firstText(doc, site.company).split('\n')[0].trim() || (tCompany && tCompany !== 'LinkedIn' ? tCompany : '')).slice(0, 200), page_title: doc.title.slice(0, 300), description };
}
