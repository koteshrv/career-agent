import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { canonicalUrl } from '../lib/canonical';
import { IS_SELFHOSTED } from '../lib/mode';

const routeConfig: Record<string, { title: string }> = {
  '/jobs': { title: 'Jobs | CareerAgent' },
  '/matches': { title: 'Matched Jobs | CareerAgent' },
  '/portals': { title: 'Company Portals | CareerAgent' },
  '/about': { title: 'About | CareerAgent' },
  '/drafts': { title: 'Drafts | CareerAgent' },
  '/pipeline': { title: 'Pipeline | CareerAgent' },
  '/profile': { title: 'Profile | CareerAgent' },
  '/settings': { title: 'Settings | CareerAgent' },
  '/security': { title: 'Security | CareerAgent' },
};

/** The public site. Canonicals point here whichever host served the page (preview deploys, self-hosted copies). */
const SITE_URL = String(import.meta.env.VITE_SITE_URL || 'https://careeragent.fyi');

function headTag<T extends HTMLElement>(selector: string, create: () => T): T {
  return (document.head.querySelector(selector) as T | null) ?? document.head.appendChild(create());
}

export function SEOUpdater() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    document.title = (routeConfig[pathname] || { title: 'CareerAgent — Real-Time Verified Jobs' }).title;

    // index.html carries no canonical or og:url: a static one there is what every route's HTML would declare.
    // A self-hosted instance is private and its job ids are local: no canonical, and noindex.
    const url = IS_SELFHOSTED ? null : canonicalUrl(SITE_URL, pathname, search);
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
