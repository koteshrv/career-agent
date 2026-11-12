import { describe, it, expect } from 'vitest';
import { parseCandidateFilters, extraFilterSql, exactRankKey } from '../src/saas/matching';

const sql = (f: any) => { const p: unknown[] = []; return { w: extraFilterSql(f, (v) => `$${p.push(v)}`), p }; };

describe('rank-all city filter', () => {
  it('parses array (body) and comma string (query), canonicalising aliases', () => {
    expect(parseCandidateFilters({ cities: ['Hyderabad'] }).cities).toEqual(['Hyderabad']);
    expect(parseCandidateFilters({ cities: 'Bangalore,Pune' }).cities).toEqual(['Bengaluru', 'Pune']);
    expect(parseCandidateFilters({}).cities).toBeUndefined();
  });
  it('builds the same cities condition as /v1/jobs', () => {
    const { w, p } = sql({ cities: ['Hyderabad'] });
    expect(w).toContain('j.cities && $1::text[]');
    expect(w).toContain('j.cities IS NULL AND j.location ~* $2');
    expect(p[0]).toEqual(['Hyderabad']);
  });
  it('no extra sql without filters; experience and seniority apply', () => {
    expect(sql({}).w).toBe('');
    expect(sql({ seniority: 'senior', yoe_min: 2 }).w).toContain('j.seniority = ');
  });
  it('cache key differs per city', () => {
    const prof: any = { skills: ['go'], target_roles: [] };
    const k = (c: string) => exactRankKey(prof, parseCandidateFilters({ country: 'IN', cities: [c] }), 'm');
    expect(k('Hyderabad')).not.toBe(k('Bengaluru'));
  });
});
