import { describe, it, expect } from 'vitest';
import {
  buildCompanyAbout,
  formatSalarySentence,
  formatBoardName,
  toCompanySlug,
} from '../src/companyAbout';

describe('companyAbout', () => {
  it('converts company names to clean slugs', () => {
    expect(toCompanySlug('Stripe')).toBe('stripe');
    expect(toCompanySlug('Tembo Health')).toBe('tembo-health');
    expect(toCompanySlug('die Bayerische')).toBe('die-bayerische');
    expect(toCompanySlug('Texas Star Nut and Food Co Inc')).toBe('texas-star-nut-and-food-co-inc');
    expect(toCompanySlug('(MALIN+GOETZ)')).toBe('malin-goetz');
    expect(toCompanySlug('  #paid  ')).toBe('paid');
  });

  it('formats salary sentences correctly', () => {
    expect(formatSalarySentence(null, null)).toBeNull();
    expect(formatSalarySentence(100000, 140000, 'USD', 'year')).toBe(
      'Disclosed compensation ranges from $100,000 to $140,000 per year.'
    );
    expect(formatSalarySentence(90000, 120000, 'EUR', 'year')).toBe(
      'Disclosed compensation ranges from €90,000 to €120,000 per year.'
    );
    expect(formatSalarySentence(14, 15, null, 'hour')).toBe(
      'Disclosed compensation ranges from $14 to $15 per hour.'
    );
    expect(formatSalarySentence(50000, 56000, 'CAD', 'year')).toBe(
      'Disclosed compensation ranges from CAD 50,000 to CAD 56,000 per year.'
    );
    expect(formatSalarySentence(150000, 150000, 'USD', 'year')).toBe(
      'Disclosed compensation is approximately $150,000 per year.'
    );
  });

  it('formats ATS board names cleanly', () => {
    expect(formatBoardName('ashby')).toBe('Ashby');
    expect(formatBoardName('greenhouse')).toBe('Greenhouse');
    expect(formatBoardName('lever')).toBe('Lever');
    expect(formatBoardName('recruitee')).toBe('Recruitee');
    expect(formatBoardName('paylocity')).toBe('Paylocity');
    expect(formatBoardName('jazzhr')).toBe('JazzHR');
  });

  it('prefers real company description when present and marks source', () => {
    const res = buildCompanyAbout({
      name: 'Acme Corp',
      slug: 'acme-corp',
      jobs: 5,
      real_description: 'Acme Corp is a provider of anvils and roadrunner deterrents.',
      real_source: 'verified_profile',
    });
    expect(res.source).toBe('verified_profile');
    expect(res.about).toBe('Acme Corp is a provider of anvils and roadrunner deterrents.');
  });

  it('generates deterministic factual paragraph for a single-role remote company', () => {
    const res = buildCompanyAbout({
      name: 'Tembo Health',
      slug: 'tembo-health',
      jobs: 1,
      recent_30d: 0,
      workplace_mix: { remote: 1 },
      roles: ['nurse practitioner (full time)'],
      categories: ['healthcare'],
      skills: ['athena health', 'dementia care', 'geriatrics'],
      seniorities: ['mid'],
      salary_min: 100000,
      salary_max: 140000,
      salary_period: 'year',
      boards: ['ashby'],
    });

    expect(res.source).toBe('computed');
    expect(res.about).toContain('Tembo Health currently has 1 open role indexed on CareerAgent.');
    expect(res.about).toContain('Workplace flexibility is entirely remote.');
    expect(res.about).toContain('Hiring spans healthcare, with key roles such as Nurse Practitioner (Full Time).');
    expect(res.about).toContain('Top in-demand skills include Athena Health, Dementia Care, and Geriatrics, concentrated across mid-level tiers.');
    expect(res.about).toContain('Disclosed compensation ranges from $100,000 to $140,000 per year.');
    expect(res.about).toContain("Postings are tracked from the company's Ashby career board.");
  });

  it('generates deterministic factual paragraph for mixed workplace multi-job company', () => {
    const res = buildCompanyAbout({
      name: 'die Bayerische',
      slug: 'die-bayerische',
      jobs: 5,
      recent_30d: 1,
      cities: ['Munich', 'München'],
      workplace_mix: { onsite: 4, hybrid: 1 },
      roles: [
        'experte für immobilienentwicklung und transformation (m/w/d)',
        'leiter kfz-schaden versicherung (m/w/d)',
      ],
      categories: ['finance', 'sales'],
      skills: ['insurance sales', 'real estate development'],
      seniorities: ['mid', 'senior'],
      salary_min: 90000,
      salary_max: 120000,
      currency: 'EUR',
      salary_period: 'year',
      boards: ['recruitee'],
    });

    expect(res.source).toBe('computed');
    expect(res.about).toContain('die Bayerische currently has 5 open roles indexed on CareerAgent, with 1 new position posted in the last 30 days.');
    expect(res.about).toContain('Workplace arrangements include 80% onsite and 20% hybrid based in Munich and München.');
    expect(res.about).toContain('Hiring spans finance and sales');
    expect(res.about).toContain('Top in-demand skills include Insurance Sales and Real Estate Development, concentrated across mid-level and senior tiers.');
    expect(res.about).toContain('Disclosed compensation ranges from €90,000 to €120,000 per year.');
    expect(res.about).toContain("Postings are tracked from the company's Recruitee career board.");
  });

  it('handles company with no salary and multiple boards gracefully', () => {
    const res = buildCompanyAbout({
      name: 'TechFlow',
      slug: 'techflow',
      jobs: 12,
      recent_30d: 12,
      cities: ['San Francisco', 'New York'],
      workplace_mix: { hybrid: 12 },
      roles: ['Senior Backend Engineer', 'Product Manager'],
      skills: ['Go', 'Kubernetes'],
      seniorities: ['senior', 'staff'],
      boards: ['greenhouse', 'lever'],
    });

    expect(res.source).toBe('computed');
    expect(res.about).toContain('TechFlow currently has 12 open roles indexed on CareerAgent, all posted within the last 30 days.');
    expect(res.about).toContain('Roles follow a hybrid work model based in San Francisco and New York.');
    expect(res.about).not.toContain('Disclosed compensation');
    expect(res.about).toContain("Postings are monitored across the company's Greenhouse and Lever career portals.");
  });
});
