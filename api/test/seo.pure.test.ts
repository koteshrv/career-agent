import { describe, it, expect } from 'vitest';
import { descriptionHtml, jobPostingLd, urlset, sitemapIndex, VALID_THROUGH_DAYS } from '../src/seo';

const base = { title: 'Backend Engineer', company: 'Acme', description: 'Build things.', url: 'https://careeragent.fyi/jobs/x',
  posted_at: '2026-10-01T00:00:00Z', last_verified_at: '2026-10-20T00:00:00Z', country_code: 'IN', location: 'Pune, Maharashtra, India', city: 'Pune' };

// Google's required JobPosting fields, plus jobLocation (or TELECOMMUTE) which is required for a posting to show.
function assertGoogleRequired(ld: any) {
  for (const k of ['title', 'description', 'datePosted', 'hiringOrganization']) expect(ld[k], k).toBeTruthy();
  expect(ld['@type']).toBe('JobPosting');
  expect(ld.hiringOrganization.name).toBeTruthy();
  expect(!!ld.jobLocation?.address?.addressCountry || ld.jobLocationType === 'TELECOMMUTE').toBe(true);
  expect(Number.isNaN(Date.parse(ld.datePosted))).toBe(false);
  expect(Date.parse(ld.validThrough)).toBeGreaterThan(Date.parse(ld.datePosted));
}

describe('jobPostingLd', () => {
  it('fills required and recommended fields', () => {
    const ld: any = jobPostingLd({ ...base, employment_type: 'contract', workplace_type: 'onsite' })!;
    assertGoogleRequired(ld);
    expect(ld.jobLocation.address).toEqual({ '@type': 'PostalAddress', addressLocality: 'Pune', addressRegion: 'Maharashtra', addressCountry: 'IN' });
    expect(ld.employmentType).toBe('CONTRACTOR');
    expect(ld.validThrough).toBe(new Date(Date.parse(base.last_verified_at) + VALID_THROUGH_DAYS * 86400_000).toISOString());
    expect(ld.baseSalary).toBeUndefined();
    expect(ld.jobLocationType).toBeUndefined();
  });
  it('uses a stated validThrough', () => {
    expect((jobPostingLd({ ...base, metadata: { valid_through: '2026-12-31T00:00:00Z' } }) as any).validThrough).toBe('2026-12-31T00:00:00.000Z');
  });
  it('emits baseSalary only when stated with currency and period', () => {
    const ld: any = jobPostingLd({ ...base, metadata: { salary_min: 1500000, salary_max: 2500000, currency: 'inr', salary_period: 'annual' } });
    expect(ld.baseSalary).toEqual({ '@type': 'MonetaryAmount', currency: 'INR', value: { '@type': 'QuantitativeValue', minValue: 1500000, maxValue: 2500000, unitText: 'YEAR' } });
    expect((jobPostingLd({ ...base, metadata: { salary_min: 15, currency: 'INR' } }) as any).baseSalary).toBeUndefined();
  });
  it('marks remote jobs TELECOMMUTE with an India applicant requirement', () => {
    const ld: any = jobPostingLd({ ...base, workplace_type: 'remote', country_code: null, location: null, city: null })!;
    assertGoogleRequired(ld);
    expect(ld.jobLocationType).toBe('TELECOMMUTE');
    expect(ld.applicantLocationRequirements).toEqual({ '@type': 'Country', name: 'India' });
  });
  it('refuses a posting without a description, or an on-site one with no location', () => {
    expect(jobPostingLd({ ...base, description: '  ' })).toBeNull();
    expect(jobPostingLd({ ...base, country_code: null })).toBeNull();
  });
});

describe('sitemap xml', () => {
  it('escapes and omits an unknown lastmod', () => {
    expect(urlset([{ id: 'a', lastmod: '2026-10-01T05:00:00Z' }, { id: 'b', lastmod: null }])).toContain('<lastmod>2026-10-01</lastmod></url>\n  <url><loc>https://careeragent.fyi/jobs/b</loc></url>');
    expect(sitemapIndex(['https://x/a?b=1&c=2'])).toContain('a?b=1&amp;c=2');
  });
});

describe('public sitemap', () => {
  it('points at the jobs-host /j/ pages when asked', () => {
    expect(urlset([{ id: 'a', lastmod: null }], true)).toContain('<loc>https://jobs.careeragent.fyi/j/a</loc>');
  });
});

describe('JobPosting details', () => {
  it('description is HTML with p and ul', () => {
    expect(descriptionHtml('About <us>\n\n- one\n- two')).toBe('<p>About &lt;us&gt;</p><ul><li>one</li><li>two</li></ul>');
  });
  it('hiringOrganization has sameAs and logo only when the domain is known', () => {
    expect((jobPostingLd(base) as any).hiringOrganization.sameAs).toBeUndefined();
    const o = (jobPostingLd({ ...base, company_domain: 'acme.com' }) as any).hiringOrganization;
    expect(o.sameAs).toBe('https://acme.com');
    expect(o.logo).toContain('/v1/logos/Acme');
  });
});
