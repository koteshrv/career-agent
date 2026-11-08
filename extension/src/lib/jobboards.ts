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

// ------------------------------------------------------------------ LinkedIn feed posts (manual single-post save)

const POST_LINK = 'a[href*="/feed/update/urn:li:"], a[href*="/posts/"]';
const POST_TEXT = '[data-testid="expandable-text-box"], [data-view-name="feed-commentary"], .update-components-text, .feed-shared-update-v2__description-wrapper, [dir="ltr"], span[dir]';

/** The post card around an action button: the nearest ancestor that links to its own permalink (class names are hashed). */
export const postWrapper = (el: Element, doc: Document): Element => {
  const card = el.closest('[role="listitem"], [componentkey^="update-card"], .feed-shared-update-v2');
  if (card) return card;
  for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) if (p.querySelector(POST_LINK)) return p;
  return doc.body;
};

function postUrl(wrapper: Element, href: string): string {
  const u = new URL(href);
  if ((u.pathname.startsWith('/posts/') || u.pathname.startsWith('/feed/update/')) && !u.pathname.includes('/company/')) return `${u.origin}${u.pathname}`;
  const urn = wrapper.outerHTML.match(/urn(?::|%3A)li(?::|%3A)(?:activity|share|ugcPost)(?::|%3A)\d+/i)?.[0].replace(/%3A/gi, ':');
  if (urn) return `https://www.linkedin.com/feed/update/${urn}/`;
  // The new feed hides the post id in other attributes (anchor ids, data): any 19-digit activity id is the permalink.
  const id = wrapper.outerHTML.match(/(?:activity|share|ugcPost)[:\-_%A3]{0,4}(\d{18,19})/i)?.[1];
  if (id) return `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`;
  const a = wrapper.querySelector<HTMLAnchorElement>(POST_LINK)?.href;
  return a ? a.split('?')[0] : '';
}

/** One LinkedIn post, or null when it has no permalink or text. Reads only that card, on the user's click. */
export function readPost(wrapper: Element, href: string): BoardJob | null {
  const description = [...wrapper.querySelectorAll<HTMLElement>(POST_TEXT)]
    .map((n) => n.innerText.trim())
    .filter((t) => t.length > 10 && !/Video Player is loading|Play Video/.test(t))
    .sort((a, b) => b.length - a.length)[0];
  if (!description) return null;
  // No permalink in the card: a stable id from the text keeps the same post from being saved twice.
  let h = 0;
  for (const c of description) h = (h * 31 + c.charCodeAt(0)) | 0;
  const actor = (wrapper.querySelector('button[aria-label^="Open control menu for post by"]')?.getAttribute('aria-label')?.replace(/^.*post by /, '') ?? wrapper.querySelector<HTMLElement>('.update-components-actor__name, .feed-shared-actor__name, a[href*="/in/"], a[href*="/company/"]')?.innerText ?? '').split('\n')[0].trim();
  // Still no permalink: open the author's activity page (a real page), with the text hash after # to keep posts distinct.
  const by = [...wrapper.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"], a[href*="/company/"]')].find((a) => actor && (a.getAttribute('aria-label')?.includes(actor) || a.querySelector(`img[alt*="${CSS.escape(actor)}"], [aria-label*="${CSS.escape(actor)}"]`)));
  const url = postUrl(wrapper, href) || (by ? `${by.href.split('?')[0].replace(/\/$/, '')}/recent-activity/all/#post-${(h >>> 0).toString(36)}` : `https://www.linkedin.com/feed/#post-${(h >>> 0).toString(36)}`);
  return {
    id: `linkedin-post:${url}`,
    url,
    title: `LinkedIn post: ${description.split('\n')[0].slice(0, 80)}`,
    company: actor.slice(0, 200) || 'LinkedIn',
    page_title: `LinkedIn post${actor ? ` by ${actor}` : ''}`,
    description: description.slice(0, 20_000),
  };
}
