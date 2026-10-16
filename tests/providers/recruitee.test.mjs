import test from 'node:test';
import assert from 'node:assert/strict';
import recruitee, { parseRecruiteeResponse } from '../../sources/providers/recruitee.mjs';

const offer = (over = {}) => ({
  title: 'Dev', careers_url: 'https://acme.recruitee.com/o/dev', city: 'Berlin', country: 'Germany', remote: true,
  description: '<p>Build &amp; ship</p>', requirements: '<ul><li>Node</li></ul>', published_at: '2026-10-15 13:41:34 UTC', ...over,
});

test('detect is pinned to <slug>.recruitee.com', () => {
  assert.equal(recruitee.detect({ careers_url: 'https://acme.recruitee.com' }).url, 'https://acme.recruitee.com/api/offers/');
  for (const bad of [{}, { careers_url: 'http://acme.recruitee.com' }, { careers_url: 'https://acme.recruitee.com.evil.example' }, { careers_url: 'https://recruitee.com' }]) {
    assert.equal(recruitee.detect(bad), null);
  }
});

test('parses location, inline description and postedAt', () => {
  const [j] = parseRecruiteeResponse({ offers: [offer()] }, 'Acme');
  assert.deepEqual(j, {
    title: 'Dev', url: 'https://acme.recruitee.com/o/dev', location: 'Berlin, Germany, Remote', company: 'Acme',
    description: 'Build & ship Node', postedAt: Date.parse('2026-10-15T13:41:34Z'),
  });
});

test('drops non-https urls, tolerates missing fields and bad shapes', () => {
  const [a, b] = parseRecruiteeResponse({ offers: [offer({ careers_url: 'http://x.example/o' }), { title: 'Bare' }] }, 'Acme');
  assert.equal(a.url, '');
  assert.equal(b.description, undefined);
  assert.equal(b.postedAt, undefined);
  assert.deepEqual(parseRecruiteeResponse(null, 'Acme'), []);
});

test('fetch uses redirect:error on the api url', async () => {
  const calls = [];
  const ctx = { fetchJson: async (u, o) => { calls.push([u, o]); return { offers: [offer()] }; } };
  assert.equal((await recruitee.fetch({ name: 'Acme', careers_url: 'https://acme.recruitee.com/' }, ctx)).length, 1);
  assert.deepEqual(calls[0], ['https://acme.recruitee.com/api/offers/', { redirect: 'error' }]);
});
