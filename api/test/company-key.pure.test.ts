import { describe, expect, it } from 'vitest';
import { companyBase, companyKey } from '../src/companyName';
import { COMPANY_CASES } from './companyCases';

describe('companyBase', () => {
  it.each(COMPANY_CASES)('%s -> %s', (raw, base) => {
    expect(companyBase(raw)).toBe(base);
  });

  it('gives every spelling of one employer the same key', () => {
    const keys = new Set(['Cisco', 'Cisco (cisco)', 'CISCO', ' cisco (Cisco) '].map(companyKey));
    expect([...keys]).toEqual(['cisco']);
  });

  it('keeps different employers apart', () => {
    expect(companyKey('Acme (India)')).not.toBe(companyKey('Acme'));
  });
});
