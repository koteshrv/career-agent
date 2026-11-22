// Google Jobs structured data for /v1/seo/jobs/:id. Fields follow
// https://developers.google.com/search/docs/appearance/structured-data/job-posting
// (required: title, description, datePosted, hiringOrganization, jobLocation or TELECOMMUTE; recommended: validThrough,
// employmentType, baseSalary).

/** Days a posting is claimed valid when the source states no end date, counted from its last verification (or posting) date. */
export const VALID_THROUGH_DAYS = 30;

const EMPLOYMENT: Record<string, string> = {
  full_time: 'FULL_TIME', part_time: 'PART_TIME', contract: 'CONTRACTOR', contractor: 'CONTRACTOR',
  internship: 'INTERN', intern: 'INTERN', temporary: 'TEMPORARY',
};
const SALARY_UNIT: Record<string, string> = {
  hour: 'HOUR', hourly: 'HOUR', day: 'DAY', daily: 'DAY', week: 'WEEK', weekly: 'WEEK',
  month: 'MONTH', monthly: 'MONTH', year: 'YEAR', yearly: 'YEAR', annual: 'YEAR', annually: 'YEAR', lpa: 'YEAR',
};

export interface SeoJob {
  title: string; company: string; description: string; url: string;
  posted_at?: Date | string | null; created_at?: Date | string | null; last_verified_at?: Date | string | null;
  country_code?: string | null; location?: string | null; city?: string | null;
  company_domain?: string | null; employment_type?: string | null; workplace_type?: string | null; metadata?: Record<string, any> | null;
}

const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain description text to the HTML Google asks for: blank-line paragraphs as <p>, runs of "-", "*" or "•" lines as <ul><li>. */
export function descriptionHtml(text: string): string {
  return text.split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    const bullet = /^[-*•]\s+/;
    return lines.every((l) => bullet.test(l))
      ? `<ul>${lines.map((l) => `<li>${escHtml(l.replace(bullet, ''))}</li>`).join('')}</ul>`
      : `<p>${lines.map(escHtml).join('<br>')}</p>`;
  }).join('');
}

const iso = (d: Date | string) => new Date(d).toISOString();

/** The JobPosting object, or null when the posting cannot qualify (no description). */
export function jobPostingLd(j: SeoJob): Record<string, unknown> | null {
  if (!j.description?.trim()) return null; // Google rejects a JobPosting without a description
  const m = j.metadata ?? {};
  const datePosted = j.posted_at || j.created_at;
  if (!datePosted) return null;
  const stated = m.valid_through ? new Date(m.valid_through) : null;
  const base = new Date(j.last_verified_at || datePosted);
  const validThrough = stated && !isNaN(+stated) ? stated : new Date(+base + VALID_THROUGH_DAYS * 86400_000);

  const parts = String(j.location ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const locality = (j.city || parts[0] || '').slice(0, 80);
  const lastPart = parts.length > 1 ? parts[parts.length - 1] : '';
  const isCountry = /^(india|in)$/i.test(lastPart);
  const region = parts.length >= 3 ? parts[1] : parts.length === 2 && !isCountry ? parts[1] : '';
  const remote = j.workplace_type === 'remote';

  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org/', '@type': 'JobPosting',
    title: j.title, description: descriptionHtml(j.description), datePosted: iso(datePosted), validThrough: iso(validThrough),
    url: j.url,
    hiringOrganization: {
      '@type': 'Organization', name: j.company,
      // Only when the company's site is known (company_domains): sameAs is that site and the logo is the one we resolved from it.
      ...(j.company_domain ? { sameAs: `https://${j.company_domain}`, logo: `https://api.careeragent.fyi/v1/logos/${encodeURIComponent(j.company)}` } : {}),
    },
  };
  const employmentType = EMPLOYMENT[String(j.employment_type ?? '').toLowerCase()];
  if (employmentType) ld.employmentType = employmentType;

  if (j.country_code) {
    ld.jobLocation = {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        ...(locality ? { addressLocality: locality } : {}),
        ...(region ? { addressRegion: region.slice(0, 80) } : {}),
        addressCountry: j.country_code,
      },
    };
  }
  if (remote) {
    ld.jobLocationType = 'TELECOMMUTE';
    ld.applicantLocationRequirements = { '@type': 'Country', name: !j.country_code || j.country_code === 'IN' ? 'India' : j.country_code };
  } else if (!j.country_code) {
    return null; // an on-site job without a location fails Google's jobLocation requirement
  }

  const r = (m.rules ?? {}) as Record<string, any>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
  const min = num(m.salary_min) ?? num(r.salary_min), max = num(m.salary_max) ?? num(r.salary_max);
  const cur = String(m.currency ?? r.currency ?? '').toUpperCase();
  const unit = SALARY_UNIT[String(m.salary_period ?? r.salary_period ?? '').toLowerCase()];
  if ((min || max) && /^[A-Z]{3}$/.test(cur) && unit) {
    ld.baseSalary = {
      '@type': 'MonetaryAmount', currency: cur,
      value: { '@type': 'QuantitativeValue', ...(min ? { minValue: min } : {}), ...(max ? { maxValue: max } : {}), unitText: unit },
    };
  }
  return ld;
}

export const SITEMAP_SHARD = 50_000; // protocol limit per file
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** `api` lists the jobs-host /j/:id pages (the public sitemaps); otherwise the SPA's /jobs/:id (the /v1/seo ones). */
export const urlset = (rows: { id: string; lastmod: Date | string | null }[], api = false) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  rows.map((r) => `\n  <url><loc>${api ? 'https://jobs.careeragent.fyi/j/' : 'https://careeragent.fyi/jobs/'}${esc(r.id)}</loc>${r.lastmod ? `<lastmod>${iso(r.lastmod).slice(0, 10)}</lastmod>` : ''}</url>`).join('') +
  `\n</urlset>`;
export const sitemapIndex = (locs: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  locs.map((l) => `\n  <sitemap><loc>${esc(l)}</loc></sitemap>`).join('') + `\n</sitemapindex>`;
