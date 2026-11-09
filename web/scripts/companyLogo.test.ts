import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyLogoUrl } from '../src/utils/company.ts';

test('companyLogoUrl returns empty string for empty or whitespace company', () => {
  assert.equal(companyLogoUrl(''), '');
  assert.equal(companyLogoUrl('   '), '');
});

test('companyLogoUrl builds relative path when apiBase is empty or omitted', () => {
  assert.equal(companyLogoUrl('Google'), '/v1/logos/Google');
  assert.equal(companyLogoUrl('Razorpay', ''), '/v1/logos/Razorpay');
});

test('companyLogoUrl builds absolute URL with apiBase and strips trailing slash', () => {
  assert.equal(companyLogoUrl('Stripe', 'https://api.careeragent.fyi'), 'https://api.careeragent.fyi/v1/logos/Stripe');
  assert.equal(companyLogoUrl('Stripe', 'https://api.careeragent.fyi/'), 'https://api.careeragent.fyi/v1/logos/Stripe');
  assert.equal(companyLogoUrl('Stripe', 'https://api.careeragent.fyi///'), 'https://api.careeragent.fyi/v1/logos/Stripe');
});

test('companyLogoUrl trims company name and URL-encodes special characters', () => {
  assert.equal(companyLogoUrl('  Razorpay  '), '/v1/logos/Razorpay');
  assert.equal(companyLogoUrl('C++ / Go', 'https://api.careeragent.fyi'), 'https://api.careeragent.fyi/v1/logos/C%2B%2B%20%2F%20Go');
  assert.equal(companyLogoUrl('Johnson & Johnson'), '/v1/logos/Johnson%20%26%20Johnson');
  assert.equal(companyLogoUrl('AT&T'), '/v1/logos/AT%26T');
  assert.equal(companyLogoUrl('Company?#1'), '/v1/logos/Company%3F%231');
});
