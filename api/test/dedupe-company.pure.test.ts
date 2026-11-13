import { describe, expect, it } from 'vitest';
import { displayCompany } from '../src/companyName';
import { dedupeKey, dedupeRows } from '../src/search/dedupe';

describe('displayCompany', () => {
  it('drops bracketed ATS tags and repeats', () => {
    expect(displayCompany('veralto (veralto) [workday]')).toBe('Veralto');
    expect(displayCompany('veralto (veralto) [workday] [workday] [workday]')).toBe('Veralto');
    expect(displayCompany('TJX (jobs.tjx.com)')).toBe('TJX');
    expect(displayCompany('ditto (ditto)')).toBe('Ditto');
  });
  it('names known ids and keeps real brackets and case', () => {
    expect(displayCompany('Spgi')).toBe('S&P Global');
    expect(displayCompany('Fa Ewgu Saasfaprod1')).toBe('Chubb');
    expect(displayCompany('Acme (India)')).toBe('Acme (India)');
    expect(displayCompany('IBM')).toBe('IBM');
  });
});

describe('dedupeRows', () => {
  const r = (company: string, title: string, location: string, t = 0) => ({ company, title, location, t });
  it('collapses the same company, title and location across name spellings, keeping the freshest in the first place', () => {
    const rows = [r('NTT DATA North America', 'Java Developer', 'Bengaluru', 1), r('Other', 'Java Developer', 'Bengaluru'), r('NTT DATA', 'Java  developer', 'Bengaluru, ', 5)];
    expect(dedupeRows(rows, (x) => x.t).map((x) => [x.company, x.t])).toEqual([['NTT DATA', 5], ['Other', 0]]);
  });
  it('keeps different locations and titles; TJX variants are one', () => {
    expect(dedupeRows([r('TJX', 'IPE Staff Engineer (4)', 'Hyderabad'), r('TJX (jobs.tjx.com)', 'IPE Staff Engineer (4)', 'Hyderabad'), r('TJX', 'IPE Staff Engineer (4)', 'Pune'), r('TJX', 'Engineer', 'Hyderabad')])).toHaveLength(3);
    expect(dedupeKey(r('Cisco (cisco)', 'A', 'B'))).toBe(dedupeKey(r('Cisco', 'a', 'b')));
  });
});

describe('dedupeRows location', () => {
  it('a trailing ", India" does not split the same posting', () => {
    const rows = [{ company: 'NTT DATA North America', title: 'X', location: 'Bengaluru' }, { company: 'NTT DATA', title: 'X', location: 'Bengaluru, India' }];
    expect(dedupeRows(rows)).toHaveLength(1);
  });
});
