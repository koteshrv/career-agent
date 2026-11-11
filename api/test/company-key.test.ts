import { describe, expect, it } from 'vitest';
import { companyBase } from '../src/companyName';
import { COMPANY_CASES } from './companyCases';

// The SQL functions (migrations/0077) must agree with src/companyName.ts, case by case.
describe('company_base() in SQL', () => {
  it('matches the JS normaliser on every case', async () => {
    const { pool } = await import('../src/db');
    const { rows } = await pool.query(
      'SELECT raw, company_base(raw) AS base, company_key(raw) AS key FROM unnest($1::text[]) AS raw',
      [COMPANY_CASES.map(([raw]) => raw)]
    );
    for (const r of rows) {
      expect(r.base, r.raw).toBe(companyBase(r.raw));
      expect(r.key, r.raw).toBe(companyBase(r.raw).toLowerCase());
    }
  });
});
