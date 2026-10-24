import { useEffect } from 'react';
import type { Job } from './api';
import { locationSummary, requirementsLine, experienceText, salaryLpa, lpaText } from './jobFacts';

const set = (sel: string, make: () => HTMLMetaElement, content: string) => {
  (document.head.querySelector(sel) ?? document.head.appendChild(make())).setAttribute('content', content);
};
const meta = (attr: 'name' | 'property', key: string) => () => {
  const m = document.createElement('meta');
  m.setAttribute(attr, key);
  return m;
};

/** Title, description and the Open Graph / Twitter copies for the page in view. SEOUpdater sets the route defaults; this overrides them. */
export function useDocumentMeta(title: string | null, description: string | null) {
  useEffect(() => {
    if (!title) return;
    document.title = title;
    set('meta[name="description"]', meta('name', 'description'), description ?? '');
    for (const [attr, key, v] of [['property', 'og:title', title], ['property', 'og:description', description ?? ''], ['name', 'twitter:title', title], ['name', 'twitter:description', description ?? '']] as const) {
      set(`meta[${attr}="${key}"]`, meta(attr, key), v);
    }
    set('meta[property="og:type"]', meta('property', 'og:type'), 'article');
  }, [title, description]);
}

/** "{title} at {company} — {city} | CareerAgent", and a description from the facts the posting has. */
export function jobMeta(job: Job): { title: string; description: string } {
  const city = (locationSummary(job) ?? '').replace(/ \+\d+$/, '').split(',')[0];
  const title = `${job.title} at ${job.company}${city ? ` — ${city}` : ''} | CareerAgent`;
  const pay = salaryLpa(job);
  const facts = [experienceText(job), pay && lpaText(pay), job.structured_metadata?.seniority].filter(Boolean).join(' · ');
  const base = requirementsLine(job) ?? `${job.title} at ${job.company}${city ? ` in ${city}` : ''}.${facts ? ` ${facts}.` : ''} Apply from the employer's own page.`;
  return { title, description: base.length > 158 ? `${base.slice(0, 157).trimEnd()}…` : base };
}
