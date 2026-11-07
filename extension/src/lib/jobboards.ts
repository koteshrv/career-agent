/**
 * LinkedIn and Naukri job pages: the stable job id and what the Queue button reads off the page the user has open.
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
  /** Native action buttons the Queue button sits next to. */
  anchor: (text: string) => boolean;
  /** List and side-rail cards, never anchored to. */
  skip: string;
}

export const SITES: Record<Site['name'], Site> = {
  linkedin: {
    name: 'linkedin',
    title: ['.job-details-jobs-unified-top-card__job-title h1', '.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
    company: ['.job-details-jobs-unified-top-card__company-name a', '.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name a', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
    description: ['.jobs-description__content', '.jobs-description-content__text', '#job-details', '.jobs-description', '.description__text'],
    anchor: (t) => t === 'apply' || t.includes('easy apply') || t === 'save' || t === 'saved',
    skip: '.job-card-container, .job-card-list, .discover-entity-type-card, .scaffold-layout__list',
  },
  naukri: {
    name: 'naukri',
    title: ['[class*="jd-header-title"]', 'h1'],
    company: ['[class*="jd-header-comp-name"] a', '[class*="jd-header-comp-name"]'],
    description: ['[class*="job-desc-container"]', '[class*="dang-inner-html"]', '.job-desc'],
    anchor: (t) => t === 'apply' || t === 'save' || t.includes('apply on company site') || t.includes('apply on recruiter site'),
    skip: '.jobTuple, .srp-jobtuple-wrapper, .cust-job-tuple',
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

/** The native Apply/Save button to sit next to, outside list cards. */
export function findAnchor(doc: Document, site: Site): HTMLElement | null {
  return [...doc.querySelectorAll<HTMLElement>('button, a')].find((el) => site.anchor(text(el).toLowerCase()) && !el.closest(site.skip)) ?? null;
}

// ------------------------------------------------------------------ LinkedIn feed posts (manual single-post save)

const POST_WRAPPER = '.feed-shared-update-v2, [data-urn], [data-id], [componentkey*="update-card"], div[role="listitem"]';
const POST_TEXT = '.update-components-text, .feed-shared-update-v2__description-wrapper, .feed-shared-update-v2__commentary, .update-components-update-v2__commentary, [dir="ltr"]';

/** The post card around an element (the feed lists many; a /posts/ or /feed/update/ page has one). */
export const postWrapper = (el: Element, doc: Document): Element => {
  const known = el.closest(POST_WRAPPER);
  if (known) return known;
  // Hashed class names: the post is the nearest ancestor that links to its own permalink.
  for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) if (p.querySelector('a[href*="/feed/update/urn:li:"], a[href*="/posts/"]')) return p;
  return doc.body;
};

function postUrl(wrapper: Element, href: string): string {
  const u = new URL(href);
  if ((u.pathname.startsWith('/posts/') || u.pathname.startsWith('/feed/update/')) && !u.pathname.includes('/company/')) return `${u.origin}${u.pathname}`;
  const urn = `${wrapper.getAttribute('data-urn') ?? ''} ${wrapper.getAttribute('data-id') ?? ''}`.match(/urn:li:(?:activity|share|ugcPost):\d+/)?.[0];
  if (urn) return `https://www.linkedin.com/feed/update/${urn}/`;
  const a = wrapper.querySelector<HTMLAnchorElement>('a[href*="/feed/update/urn:li:"], a[href*="/posts/"]')?.href;
  return a ? a.split('?')[0] : '';
}

/** What the user is looking at in one LinkedIn post, or null when it has no permalink or text. Reads only that card. */
export function readPost(wrapper: Element, href: string): BoardJob | null {
  const url = postUrl(wrapper, href);
  const description = [...wrapper.querySelectorAll<HTMLElement>(POST_TEXT)]
    .map((n) => n.innerText.trim())
    .find((t) => t.length > 10 && !/Video Player is loading|Play Video/.test(t));
  if (!url || !description) return null;
  const actor = (wrapper.querySelector<HTMLElement>('.update-components-actor__name, .feed-shared-actor__name')?.innerText ?? '').split('\n')[0].trim();
  return {
    id: `linkedin-post:${url}`,
    url,
    title: `LinkedIn post: ${description.split('\n')[0].slice(0, 80)}`,
    company: actor.slice(0, 200) || 'LinkedIn',
    page_title: `LinkedIn post${actor ? ` by ${actor}` : ''}`,
    description: description.slice(0, 20_000),
  };
}
