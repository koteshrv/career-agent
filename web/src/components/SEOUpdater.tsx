import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { canonicalUrl } from '../lib/canonical';
import { contentMeta } from '../lib/content';

const DEFAULT_DESCRIPTION = 'Jobs straight from company career sites, including Indian hiring systems, scored against your resume. Free to browse; Pro adds AI match scores and drafts.';
const routeConfig: Record<string, { title: string; description?: string }> = {
  '/': { title: 'CareerAgent: jobs straight from company career sites, scored against your resume', description: DEFAULT_DESCRIPTION },
  '/jobs': { title: 'Jobs | CareerAgent', description: 'Search open roles straight from employers’ own career sites. Free, no account needed.' },
  '/matches': { title: 'Matched Jobs | CareerAgent' },
  '/portals': { title: 'Company Portals | CareerAgent', description: 'Every employer CareerAgent indexes, with live open-role counts.' },
  '/about': { title: 'About | CareerAgent', description: 'Who builds CareerAgent, how the job index is made, and how your data is handled.' },
  '/pricing': { title: 'Pricing | CareerAgent', description: 'Free to browse. Pro adds AI match scores, drafts and match alerts from ₹299 a month + GST, with a 7-day full refund.' },
  '/privacy': { title: 'Privacy | CareerAgent', description: 'What the hosted CareerAgent stores, who processes it and where, how long it is kept, and your rights under India’s DPDP Act.' },
  '/terms': { title: 'Terms of service | CareerAgent', description: 'The agreement between you and CareerAgent, in plain words.' },
  '/refund': { title: 'Cancellation and refunds | CareerAgent', description: 'Cancel Pro any time. Full refund within 7 days of your first payment.' },
  '/shipping': { title: 'Shipping and delivery | CareerAgent', description: 'CareerAgent Pro is delivered digitally to your account. Nothing physical is shipped.' },
  '/contact': { title: 'Contact | CareerAgent', description: 'Support, bug reports, privacy requests and the grievance officer.' },
  '/signin': { title: 'Sign in | CareerAgent' },
  '/drafts': { title: 'Drafts | CareerAgent' },
  '/pipeline': { title: 'Pipeline | CareerAgent' },
  '/profile': { title: 'Profile | CareerAgent' },
  '/settings': { title: 'Settings | CareerAgent' },
};

/** The public site. Canonicals point here whichever host served the page (preview deploys, self-hosted copies). */
const SITE_URL = String(import.meta.env.VITE_SITE_URL || 'https://careeragent.fyi');

function headTag<T extends HTMLElement>(selector: string, create: () => T): T {
  return (document.head.querySelector(selector) as T | null) ?? document.head.appendChild(create());
}

export function SEOUpdater() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    const route = routeConfig[pathname] ?? contentMeta(pathname);
    document.title = route?.title || 'CareerAgent — Real-Time Verified Jobs';
    const description = route?.description || DEFAULT_DESCRIPTION;
    for (const sel of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
      document.head.querySelector(sel)?.setAttribute('content', description);
    }

    // index.html carries no canonical or og:url: a static one there is what every route's HTML would declare.
    const url = canonicalUrl(SITE_URL, pathname, search);
    const canonical = document.head.querySelector('link[rel="canonical"]');
    const ogUrl = document.head.querySelector('meta[property="og:url"]');
    if (url) {
      headTag('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' })).href = url;
      headTag('meta[property="og:url"]', () => {
        const m = document.createElement('meta');
        m.setAttribute('property', 'og:url');
        return m;
      }).content = url;
    } else {
      canonical?.remove();
      ogUrl?.remove();
    }
    headTag('meta[name="robots"]', () => Object.assign(document.createElement('meta'), { name: 'robots' })).content = url ? 'index, follow' : 'noindex';
  }, [pathname, search]);

  return null;
}
