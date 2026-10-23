// @ts-check
// We Work Remotely per-category RSS feeds. The main feed is only the latest 95 items; the
// category feeds together hold ~480 (dedup by link). TERMS as weworkremotely.mjs: credit WWR
// with a link to the job's weworkremotely.com page; do not use their name/logo as branding.
// Entry: `categories` overrides the default slug list.
import { parseWwrFeed } from './weworkremotely.mjs';

const CATEGORIES = [
  'remote-programming-jobs', 'remote-full-stack-programming-jobs', 'remote-back-end-programming-jobs',
  'remote-front-end-programming-jobs', 'remote-devops-sysadmin-jobs', 'remote-design-jobs',
  'remote-customer-support-jobs', 'remote-product-jobs', 'remote-sales-and-marketing-jobs',
  'remote-management-and-finance-jobs', 'all-other-remote-jobs',
];

export default {
  id: 'weworkremotely-categories',
  detect: entry => (entry?.provider === 'weworkremotely-categories' ? { url: 'https://weworkremotely.com/remote-jobs.rss' } : null),
  async fetch(entry, ctx) {
    const cats = Array.isArray(entry?.categories) && entry.categories.length ? entry.categories : CATEGORIES;
    const seen = new Set();
    const out = [];
    for (const cat of cats) {
      if (!/^[a-z0-9-]+$/.test(cat)) continue;
      const xml = await ctx.fetchText(`https://weworkremotely.com/categories/${cat}.rss`, { redirect: 'error' });
      for (const j of parseWwrFeed(xml)) if (!seen.has(j.url)) { seen.add(j.url); out.push(j); }
    }
    return out;
  },
};
