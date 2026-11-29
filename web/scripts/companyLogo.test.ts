import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyLogoUrl, isPixelDataNearEmptyOrWhite } from '../src/utils/company.ts';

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

test('isPixelDataNearEmptyOrWhite detects 100% transparent pixel buffer', () => {
  // 16x16 transparent image (all alpha = 0)
  const total = 16 * 16;
  const data = new Uint8Array(total * 4); // all 0s
  assert.equal(isPixelDataNearEmptyOrWhite(data, total), true);
});

test('isPixelDataNearEmptyOrWhite detects solid white and near-white pixel buffer', () => {
  // 16x16 solid white image (255, 255, 255, 255)
  const total = 16 * 16;
  const data = new Uint8Array(total * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = 255;
  }
  assert.equal(isPixelDataNearEmptyOrWhite(data, total), true);

  // Near-white image (#f5f5f5)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 245;
    data[i + 1] = 245;
    data[i + 2] = 245;
    data[i + 3] = 255;
  }
  assert.equal(isPixelDataNearEmptyOrWhite(data, total), true);
});

test('isPixelDataNearEmptyOrWhite detects sparse/empty buffer with negligible content', () => {
  const total = 16 * 16; // 256 pixels
  const data = new Uint8Array(total * 4); // mostly transparent
  // Only 1 pixel of color (less than 2% / minRequired 2)
  data[0] = 30;
  data[1] = 30;
  data[2] = 30;
  data[3] = 255;
  assert.equal(isPixelDataNearEmptyOrWhite(data, total), true);
});

test('isPixelDataNearEmptyOrWhite recognizes legitimate non-empty logos', () => {
  const total = 16 * 16; // 256 pixels
  const data = new Uint8Array(total * 4);
  // 30 dark pixels on transparent background (e.g. an icon silhouette)
  for (let p = 0; p < 30; p++) {
    const i = p * 4;
    data[i] = 20;
    data[i + 1] = 20;
    data[i + 2] = 20;
    data[i + 3] = 255;
  }
  assert.equal(isPixelDataNearEmptyOrWhite(data, total), false);

  // A blue logo with white background (e.g. Twitter/Intel)
  const data2 = new Uint8Array(total * 4);
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (p < 50) {
      // Blue logo mark
      data2[i] = 0;
      data2[i + 1] = 100;
      data2[i + 2] = 220;
      data2[i + 3] = 255;
    } else {
      // White surrounding area
      data2[i] = 255;
      data2[i + 1] = 255;
      data2[i + 2] = 255;
      data2[i + 3] = 255;
    }
  }
  assert.equal(isPixelDataNearEmptyOrWhite(data2, total), false);
});

test('companyLogoUrl never builds a URL for raw slugs, tenant ids or board words', () => {
  assert.equal(companyLogoUrl('veralto (veralto) [workday] https://x.myworkdayjobs.com/y'), '');
  assert.equal(companyLogoUrl('0a1b2c3d4e5f6a7b8c9d'), '');
  assert.equal(companyLogoUrl('Careers'), '');
  assert.equal(companyLogoUrl('x'.repeat(81)), '');
  assert.equal(companyLogoUrl('JP Morgan Chase'), '/v1/logos/JP%20Morgan%20Chase');
});
