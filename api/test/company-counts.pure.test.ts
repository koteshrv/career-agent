import { describe, expect, it } from 'vitest';
import { toCompanySlug } from '../src/companyAbout';
import { companyBase, companyKey } from '../src/companyName';

/**
 * Pure simulation of the aggregation logic used by /v1/companies and stats rollup.
 * Both must use the same definition:
 *   - active, visible jobs: status = 'active' AND is_flagged = false AND hidden_reason IS NULL
 *   - same company key normalisation: canonical slug
 */
interface RawJob {
  company: string;
  status: 'active' | 'expired';
  is_flagged: boolean;
  hidden_reason: string | null;
}

function aggregateVisibleCompanies(jobs: RawJob[]) {
  // 1. Filter: active, visible jobs only
  const visible = jobs.filter(
    (j) => j.status === 'active' && !j.is_flagged && j.hidden_reason === null
  );

  // 2. Group by canonical slug
  const groups = new Map<string, { names: string[]; count: number }>();
  for (const job of visible) {
    const slug = toCompanySlug(job.company);
    if (!slug) continue;
    const entry = groups.get(slug) || { names: [], count: 0 };
    entry.names.push(companyBase(job.company));
    entry.count += 1;
    groups.set(slug, entry);
  }

  // 3. Resolve canonical display name (most frequent spelling)
  const companies = [...groups.entries()].map(([slug, data]) => {
    // Mode calculation
    const counts = new Map<string, number>();
    for (const name of data.names) {
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return {
      slug,
      name: sorted[0][0],
      job_count: data.count,
    };
  }).sort((a, b) => b.job_count - a.job_count || a.name.localeCompare(b.name));

  const totalActiveJobs = companies.reduce((sum, c) => sum + c.job_count, 0);

  return {
    companies,
    totals: {
      companies: companies.length,
      active_jobs: totalActiveJobs,
    },
  };
}

describe('Task 1: Company counts and visibility definition', () => {
  it('groups punctuation, case, and spacing variants under the same company key', () => {
    expect(toCompanySlug('Bajaj Finserv')).toBe('bajaj-finserv');
    expect(toCompanySlug('Bajaj  Finserv')).toBe('bajaj-finserv');
    expect(toCompanySlug('Bajaj-Finserv')).toBe('bajaj-finserv');
    expect(toCompanySlug('Acme Corp.')).toBe('acme-corp');
    expect(toCompanySlug('Acme Corp')).toBe('acme-corp');
    expect(toCompanySlug('Cisco (cisco)')).toBe('cisco');
    expect(toCompanySlug('Cisco')).toBe('cisco');
  });

  it('keeps distinct regional entities apart', () => {
    expect(toCompanySlug('Acme (India)')).toBe('acme-india');
    expect(toCompanySlug('Acme')).toBe('acme');
    expect(toCompanySlug('Acme (India)')).not.toBe(toCompanySlug('Acme'));
  });

  it('excludes hidden jobs and companies with only hidden jobs from totals', () => {
    const jobs: RawJob[] = [
      // Acme: 3 visible, 2 hidden
      { company: 'Acme Corp.', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Acme Corp.', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Acme Corp (acme)', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Acme Corp.', status: 'active', is_flagged: false, hidden_reason: 'duplicate' },
      { company: 'Acme Corp.', status: 'active', is_flagged: false, hidden_reason: 'staffing' },

      // Stripe: 2 visible
      { company: 'Stripe', status: 'active', is_flagged: false, hidden_reason: null },
      { company: ' stripe ', status: 'active', is_flagged: false, hidden_reason: null },

      // HiddenCo: active but hidden_reason = scam
      { company: 'HiddenCo', status: 'active', is_flagged: false, hidden_reason: 'scam' },
      { company: 'HiddenCo', status: 'active', is_flagged: false, hidden_reason: 'junk' },

      // FlaggedCo: flagged = true
      { company: 'FlaggedCo', status: 'active', is_flagged: true, hidden_reason: null },

      // OldCo: expired
      { company: 'OldCo', status: 'expired', is_flagged: false, hidden_reason: null },
    ];

    const result = aggregateVisibleCompanies(jobs);

    // HiddenCo, FlaggedCo, and OldCo must not appear in companies list
    expect(result.companies).toEqual([
      { slug: 'acme-corp', name: 'Acme Corp.', job_count: 3 },
      { slug: 'stripe', name: 'Stripe', job_count: 2 },
    ]);

    // Totals must match visible counts
    expect(result.totals.companies).toBe(2);
    expect(result.totals.active_jobs).toBe(5);
  });

  it('landing page overview totals and companies index totals agree exactly', () => {
    const sampleJobs: RawJob[] = [
      { company: 'Bajaj Finserv', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Bajaj  Finserv', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Larsen & Toubro', status: 'active', is_flagged: false, hidden_reason: null },
      { company: 'Ghost Company', status: 'active', is_flagged: false, hidden_reason: 'ghost' },
    ];

    const index = aggregateVisibleCompanies(sampleJobs);
    
    // Simulate stats overview rollup calculation
    const visibleJobs = sampleJobs.filter((j) => j.status === 'active' && !j.is_flagged && j.hidden_reason === null);
    const distinctSlugs = new Set(visibleJobs.map((j) => toCompanySlug(j.company)).filter(Boolean));

    const overviewTotals = {
      jobs: visibleJobs.length,
      companies: distinctSlugs.size,
    };

    expect(index.totals.active_jobs).toBe(overviewTotals.jobs);
    expect(index.totals.companies).toBe(overviewTotals.companies);
    expect(index.totals.active_jobs).toBe(3);
    expect(index.totals.companies).toBe(2);
  });
});
