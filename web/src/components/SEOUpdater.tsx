import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { canonicalUrl } from '../lib/canonical';
import { contentMeta } from '../lib/content';
import { DEFAULT_DESCRIPTION, routeConfig } from '../lib/routeMeta';

/** The public site. Canonicals point here whichever host served the page (preview deploys, self-hosted copies). */
const SITE_URL = String(import.meta.env.VITE_SITE_URL || 'https://careeragent.fyi');

const JOBS_URL = String(import.meta.env.VITE_JOBS_HOST || 'https://jobs.careeragent.fyi');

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
    const url = canonicalUrl(SITE_URL, pathname, search, JOBS_URL);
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
