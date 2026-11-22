import { describe, expect, it } from 'vitest';
import { pickTitles, rankCompanies, suggestQuery } from '../src/suggest';

describe('suggestQuery', () => {
  it('trims, collapses and caps; too short or non-string is null', () => {
    expect(suggestQuery('  react   dev ')).toBe('react dev');
    expect(suggestQuery('a')).toBeNull();
    expect(suggestQuery(undefined)).toBeNull();
    expect(suggestQuery('x'.repeat(200))!.length).toBe(60);
    expect(suggestQuery(['data', 'x'])).toBe('data');
  });
});

describe('pickTitles', () => {
  const hits = [{ title: 'Data Engineer' }, { title: 'data engineer' }, { title: 'Senior Data Engineer' }, { title: 'Backend Developer' }];
  it('dedupes and drops titles that do not start with the typed words', () => {
    expect(pickTitles(hits, 'data')).toEqual([
      { type: 'title', text: 'Data Engineer' },
      { type: 'title', text: 'Senior Data Engineer' },
    ]);
    expect(pickTitles(hits, 'backend data')).toEqual([]);
    expect(pickTitles([{ title: 5 }], 'dev')).toEqual([]);
  });
  it('caps at 5', () => {
    expect(pickTitles(Array.from({ length: 20 }, (_, i) => ({ title: `Dev ${i}` })), 'dev')).toHaveLength(5);
  });
});

describe('rankCompanies', () => {
  const idx = [
    { name: 'Credit Suisse', job_count: 900 },
    { name: 'Accredited', job_count: 500 },
    { name: 'CRED', job_count: 10 },
    { name: 'Credence', job_count: 50 },
    { name: 'Credera', job_count: 70 },
    { name: 'Unrelated', job_count: 5000 },
  ];
  it('exact, then prefix, then substring, then job count; max 3, companies only', () => {
    expect(rankCompanies(idx, 'cred')).toEqual([
      { type: 'company', text: 'CRED' },
      { type: 'company', text: 'Credit Suisse' },
      { type: 'company', text: 'Credera' },
    ]);
    expect(rankCompanies(idx, 'cred', 5).map((s) => s.text)).toEqual(['CRED', 'Credit Suisse', 'Credera', 'Credence', 'Accredited']);
    expect(rankCompanies(idx, 'zzz')).toEqual([]);
  });
});
