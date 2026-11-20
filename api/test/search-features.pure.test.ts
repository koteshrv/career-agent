import { describe, expect, it } from 'vitest';
import { parseOperators } from '../src/search/operators';
import { checkParams, didYouMean, editDistance } from '../src/search/queryParams';
import { parseFacetsParam, shapeFacets } from '../src/search/facets';
import { diffMeiliSettings } from '../src/meili/drift';
import { desiredMeiliSettings } from '../src/meili/sync';
import { hideSmall, jobStats, MIN_COUNT } from '../src/jobStats';
import { parseCandidateFilters } from '../src/saas/matching';

describe('query operators', () => {
  it('splits uppercase OR outside quotes into alternatives', () => {
    expect(parseOperators('react OR vue')).toEqual({ q: 'react, vue', titleOnly: false, alternatives: 2 });
    expect(parseOperators('"spring boot" OR java developer').q).toBe('"spring boot", java developer');
  });
  it('leaves lowercase or, OR inside quotes and leading minus alone', () => {
    expect(parseOperators('java or kotlin').q).toBe('java or kotlin');
    expect(parseOperators('"this OR that"').q).toBe('"this OR that"');
    expect(parseOperators('java -php OR go').q).toBe('java -php, go');
  });
  it('title: restricts to the title and combines with OR', () => {
    expect(parseOperators('title:engineer')).toEqual({ q: 'engineer', titleOnly: true, alternatives: 1 });
    expect(parseOperators('title:"data engineer" OR analyst')).toEqual({ q: '"data engineer", analyst', titleOnly: true, alternatives: 2 });
    expect(parseOperators('senior title:engineer').titleOnly).toBe(false);
  });
  it('falls back to the raw query on doubt', () => {
    for (const q of ['OR java', 'java OR', 'a OR OR b', 'a OR b OR c OR d OR e OR f', '"unbalanced OR x', 'title:', 'title:   ']) {
      const r = parseOperators(q);
      expect(r.q).toBe(q);
      expect(r.titleOnly).toBe(false);
    }
  });
});

describe('ignored params and values', () => {
  it('names unknown params with a near-miss suggestion', () => {
    const r = checkParams({ q: 'x', workplace_typ: 'remote', zzzzzz: '1' });
    expect(r.ignored_params).toEqual([{ name: 'workplace_typ', did_you_mean: 'workplace_type' }, { name: 'zzzzzz' }]);
  });
  it('names unknown vocabulary values, accepts normalised ones', () => {
    const r = checkParams({ workplace_type: 'remot', seniority: 'senoir,Senior', job_category: 'Data Science', employment_type: 'full-time', sector: 'banking,bankng' });
    expect(r.ignored_values).toContainEqual({ param: 'workplace_type', value: 'remot', did_you_mean: 'remote' });
    expect(r.ignored_values).toContainEqual({ param: 'seniority', value: 'senoir', did_you_mean: 'senior' });
    expect(r.ignored_values).toContainEqual({ param: 'sector', value: 'bankng', did_you_mean: 'banking' });
    expect(r.ignored_values.find((v) => v.value === 'Senior')).toBeUndefined();
    expect(r.ignored_values.find((v) => v.param === 'employment_type')).toBeUndefined();
  });
  it('is empty for a clean query', () => {
    expect(checkParams({ q: 'x', limit: '20', facets: 'skills' })).toEqual({ ignored_params: [], ignored_values: [] });
  });
  it('edit distance basics', () => {
    expect(editDistance('kitten', 'sitting', 5)).toBe(3);
    expect(didYouMean('xyz', ['remote'])).toBeUndefined();
  });
});

describe('facets', () => {
  it('parses only known facet names', () => {
    expect(parseFacetsParam('Skills, seniority,nope,skills')).toEqual(['skills', 'seniority']);
    expect(parseFacetsParam(undefined)).toEqual([]);
  });
  it('shapes counts most frequent first and cuts skills to the top 20', () => {
    const skills = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`s${i}`, i + 1]));
    const out = shapeFacets({ skills, seniority: { mid: 2, senior: 9 } }, ['seniority', 'skills', 'job_category']);
    expect(out.seniority).toEqual([{ key: 'senior', count: 9 }, { key: 'mid', count: 2 }]);
    expect(out.skills).toHaveLength(20);
    expect(out.skills[0]).toEqual({ key: 's29', count: 30 });
    expect(out.job_category).toBeUndefined();
  });
});

describe('meili settings drift', () => {
  const desired = desiredMeiliSettings();
  it('is empty when live matches (extra live keys and filterable order ignored)', () => {
    const live = { ...desired, filterableAttributes: [...(desired.filterableAttributes as string[])].reverse(), displayedAttributes: ['*'] };
    expect(diffMeiliSettings(live, desired)).toEqual([]);
  });
  it('reports a missing facet setting and a ranking-rule reorder', () => {
    const live: Record<string, unknown> = { ...desired, faceting: { maxValuesPerFacet: 100, sortFacetValuesBy: { '*': 'alpha' } }, rankingRules: ['words', 'typo'] };
    expect(diffMeiliSettings(live, desired).map((d) => d.setting).sort()).toEqual(['faceting', 'rankingRules']);
  });
  it('sets facet values by count above the largest vocabulary', () => {
    expect((desired.faceting as any).sortFacetValuesBy['*']).toBe('count');
    expect((desired.faceting as any).maxValuesPerFacet).toBeGreaterThanOrEqual(100);
  });
});

describe('candidates evaluated filter', () => {
  it('evaluated=1 and ai_only=1 both mean AI reviewed; sort=ai passes', () => {
    expect(parseCandidateFilters({ evaluated: '1', sort: 'ai' })).toMatchObject({ ai_only: true, sort: 'ai' });
    expect(parseCandidateFilters({ ai_only: '1' }).ai_only).toBe(true);
    expect(parseCandidateFilters({ evaluated: '0' }).ai_only).toBeUndefined();
  });
});

describe('job stats', () => {
  it('hides counts below the threshold', () => {
    expect(hideSmall(MIN_COUNT - 1)).toBeNull();
    expect(hideSmall(MIN_COUNT)).toBe(MIN_COUNT);
  });
  it('returns counts only, per count', async () => {
    const q = async () => ({ rows: [{ views: 120, applies: 3 }] });
    expect(await jobStats('11111111-1111-1111-1111-111111111111', q)).toEqual({
      job_id: '11111111-1111-1111-1111-111111111111', window_days: 30, min_count: 5, views: 120, applies: null,
    });
  });
});
