import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSalary } from '../src/lib/utils.ts';

test('rupee salaries read in lakhs per annum', () => {
  assert.equal(formatSalary(1_200_000, 1_800_000, 'INR'), '₹12–18 LPA');
  assert.equal(formatSalary(1_250_000, null, '₹'), '₹12.5 LPA');
  assert.equal(formatSalary(12, 18, 'INR'), '₹12–18 LPA');
  assert.equal(formatSalary(1_500_000, 2_000_000, null, 'IN'), '₹15–20 LPA');
});

test('other currencies get their own symbol', () => {
  assert.equal(formatSalary(120_000, 150_000, 'USD'), '$120,000–$150,000');
  assert.equal(formatSalary(60_000, null, '€'), '€60,000');
  assert.equal(formatSalary(50_000, 70_000, 'GBP'), '£50,000–£70,000');
  assert.equal(formatSalary(5000, null, null), '5,000');
  assert.equal(formatSalary(null, null, 'USD'), null);
});
