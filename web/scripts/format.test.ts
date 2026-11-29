import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSalary, fmtNum, fmtBig, formatListDate } from '../src/lib/utils.ts';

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

test('counts use one grouping everywhere', () => {
  assert.equal(fmtNum(1_184_591), '11,84,591');
  assert.equal(fmtNum(999), '999');
});

test('one date format for lists and stamps, year only when not this one', () => {
  const now = Date.parse('2026-11-23T12:00:00');
  assert.match(formatListDate('2026-11-22T22:59:00', now), /^22 Nov, 10:59 pm$/);
  assert.match(formatListDate('2025-11-22T22:59:00', now), /^22 Nov 2025, 10:59 pm$/);
  assert.equal(formatListDate('junk'), '');
});

test('fmtBig reads large totals as 1.18M+ or 178k+, rounded down', () => {
  assert.equal(fmtBig(1_184_591), '1.18M+');
  assert.equal(fmtBig(1_999_999), '1.99M+');
  assert.equal(fmtBig(1_000_000), '1.00M+');
  assert.equal(fmtBig(178_450), '178k+');
  assert.equal(fmtBig(1000), '1k+');
  assert.equal(fmtBig(950), '950');
});
