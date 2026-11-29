import { describe, expect, it } from 'vitest';
import { diversify } from '../src/saas/diversify';

const c = (company: string, title: string, similarity: number | null) => ({ company, title, similarity });

describe('diversify', () => {
  it('drops copies (same company, title and similarity) and keeps the order', () => {
    const out = diversify([c('Virtusa', 'Lead SWE', 0.77), c('Virtusa', 'Lead SWE', 0.77), c('Virtusa', 'Lead SWE', 0.75), c('EPAM', 'Lead SWE', 0.77)], 10, 5);
    expect(out.map((x) => [x.company, x.similarity])).toEqual([['Virtusa', 0.77], ['Virtusa', 0.75], ['EPAM', 0.77]]);
  });
  it('lets one company take at most perCompany places, and stops at limit', () => {
    const many = Array.from({ length: 9 }, (_, i) => c('Virtusa', `Role ${i}`, 0.9 - i / 100));
    const out = diversify([...many, c('Zoho', 'A', 0.5), c('Zoho', 'B', 0.4)], 20, 3);
    expect(out.map((x) => x.company)).toEqual(['Virtusa', 'Virtusa', 'Virtusa', 'Zoho', 'Zoho']);
    expect(diversify(many, 2, 5)).toHaveLength(2);
  });
  it('is case-insensitive on company and title, and handles null similarity', () => {
    const out = diversify([c('Virtusa', 'Lead', null), c(' virtusa', 'LEAD ', null)], 5, 5);
    expect(out).toHaveLength(1);
  });
});
