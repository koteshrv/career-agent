import { describe, expect, it, vi } from 'vitest';
import { buildMeiliFilter, buildMeiliQuery } from '../src/meili/filter';
import { meiliSearchJobs } from '../src/meili/search';
import { desiredMeiliSettings } from '../src/meili/sync';
import { diffMeiliSettings } from '../src/meili/drift';
import { meiliSynonyms, synonymsOf } from '../src/search/synonyms';
import { citiesCond } from '../src/search/rank';
import { payCond, noticeCond } from '../src/search/pay';
import { buildApplied } from '../src/search/applied';
import { companyPrefixKeys } from '../src/companyName';
import { companyMatchRank } from '../src/suggest';
import type { JobSearch } from '../src/app';

const base: JobSearch = { qTerms: ['engineer'], countries: [], sort: 'relevance', limit: 20, offset: 0 };

describe('meili settings', () => {
  it('exactness ranks before attribute, so an exact company token beats a title prefix', () => {
    const r = desiredMeiliSettings().rankingRules as string[];
    expect(r.indexOf('exactness')).toBeLessThan(r.indexOf('attribute'));
  });
  it('synonyms come from the Postgres groups and drift is detected', () => {
    const d = desiredMeiliSettings();
    expect(d.synonyms).toEqual(meiliSynonyms());
    expect((d.synonyms as any).k8s).toEqual(['kubernetes']);
    expect((d.synonyms as any)['ml']).toEqual(synonymsOf('ml'));
    expect(diffMeiliSettings({ ...d, synonyms: {} }, d).map((x) => x.setting)).toEqual(['synonyms']);
    expect(diffMeiliSettings({ ...d }, d)).toEqual([]);
  });
});

describe('Meili vs SQL filter parity', () => {
  it('company: exact key or prefix keys (SQL: company_key = ? OR LOWER(company) LIKE prefix%)', () => {
    const keys = companyPrefixKeys(['Credit Suisse', 'CRED', 'Accredited'], 'cred');
    expect(keys.sort()).toEqual(['cred', 'credit suisse']);
    expect(buildMeiliFilter({ ...base, company: 'cred' }, { companyKeys: keys })).toContain('company_key IN [');
    expect(buildMeiliFilter({ ...base, company: 'cred' })).toBe('company_key = "cred"');
  });
  it('country IN also admits country-less docs in the India index only', () => {
    expect(buildMeiliFilter({ ...base, countries: ['IN'] }, { nullCountryIsIndia: true })).toBe('(country = "IN" OR country IS NULL)');
    expect(buildMeiliFilter({ ...base, countries: ['IN'] })).toBe('country = "IN"');
    expect(buildMeiliFilter({ ...base, countries: ['US'] }, { nullCountryIsIndia: true })).toBe('country = "US"');
  });
  it('named cities admit cities-less docs when the text fallback runs in Postgres', () => {
    const f = buildMeiliFilter({ ...base, nlf: { cities: ['Pune'] } }, { cityTextFallback: true });
    expect(f).toBe('(cities = "Pune" OR (cities IS EMPTY OR cities IS NULL))');
    const sql = citiesCond(['Pune'], false);
    expect(sql.sql).toContain('cities IS NULL AND location ~* ?');
    expect(citiesCond(['Pune', 'No city listed'], false).sql).not.toContain('location');
  });
  it('null category passes only when words remain, as jobFilter', () => {
    const nlf = { job_category: 'engineering' };
    expect(buildMeiliFilter({ ...base, nlf })).toContain('OR job_category IS NULL');
    expect(buildMeiliFilter({ ...base, qTerms: [], nlf })).not.toContain('job_category IS NULL');
  });
});

describe('phrase queries', () => {
  it('a quoted phrase goes first so matchingStrategy last drops the loose word, not the phrase', () => {
    expect(buildMeiliQuery({ ...base, qTerms: ['"react native" python'] })).toBe('"react native" python');
    expect(buildMeiliQuery({ ...base, qTerms: ['python "react native"'] })).toBe('"react native" python');
    expect(buildMeiliQuery({ ...base, qTerms: ['python', '"react native"'] })).toBe('"react native" python');
    expect(buildMeiliQuery({ ...base, qTerms: ['python react'] })).toBe('python react');
  });
});

describe('include_unstated', () => {
  it('default lets a missing fact pass; false requires it', () => {
    expect(payCond(10, 20).sql).toContain('IS NULL OR');
    expect(payCond(10, 20, false).sql).not.toContain('IS NULL OR');
    expect(payCond(10, 20, false).sql).toContain('> 0 AND');
    expect(noticeCond(30).sql).toContain('ELSE true END');
    expect(noticeCond(30, false).sql).toContain('ELSE false END');
  });
});

describe('applied', () => {
  it('drops empty filters, flags an implicit country', () => {
    const a = buildApplied({ q: 'go', company: '', cities: [], include_unstated: false, yoe_min: 0 }, 'IN', 'profile', 100, ['foo']);
    expect(a.filters).toEqual({ q: 'go', yoe_min: 0 });
    expect(a).toMatchObject({ country: 'IN', country_source: 'profile', implicit_country: true, max_depth: 100, dropped_filters: ['foo'] });
    expect(buildApplied({}, 'IN', 'request', 1).implicit_country).toBe(false);
  });
});

describe('company match rank', () => {
  it('exact < prefix < substring < none', () => {
    expect(['cred', 'credit', 'accredited', 'zzz'].map((n) => companyMatchRank(n, 'cred'))).toEqual([0, 1, 2, -1]);
  });
});

describe('post-filtered Meili paging', () => {
  const mk = (windows: string[][], survive: (id: string) => boolean) => {
    const search = vi.fn();
    for (const w of windows) search.mockResolvedValueOnce({ hits: w.map((id) => ({ id })), processingTimeMs: 1, estimatedTotalHits: 5000 });
    const db = { read: () => ({ bind: (ids: string[]) => ({ all: async () => ({ results: ids.filter(survive).map((id) => ({ id, group_id: null })) }) }) }) } as any;
    return { client: { index: 'jobs', search } as any, db, search };
  };
  const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => `j${from + i}`);
  const salary: JobSearch = { ...base, nlf: { salary_lpa_min: 10 } };

  it('keeps scanning windows to fill the page and flags the total as estimated', async () => {
    const { client, db, search } = mk([ids(0, 100), ids(100, 100), ids(200, 100)], (id) => Number(id.slice(1)) % 10 === 0);
    const r = await meiliSearchJobs(client, salary, db);
    expect(search).toHaveBeenCalledTimes(3);
    expect(r.rows).toHaveLength(21); // limit + 1 for has_more
    expect(r.total_estimated).toBe(true);
    expect(r.total).toBeLessThan(5000); // from survivors, not Meili's raw estimate
  });
  it('exhausted hits give an exact total, not estimated', async () => {
    const { client, db } = mk([ids(0, 100), ids(100, 5)], (id) => Number(id.slice(1)) % 10 === 0);
    const r = await meiliSearchJobs(client, salary, db);
    expect(r.total).toBe(11);
    expect(r.total_estimated).toBeUndefined();
  });
});
