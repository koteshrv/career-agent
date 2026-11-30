// npm test (Node 23.6+ runs TypeScript directly)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalUrl } from '../src/lib/canonical.ts';

const SITE = 'https://careeragent.fyi/';

test('each public page is its own canonical on the site origin', () => {
  assert.equal(canonicalUrl(SITE, '/', ''), 'https://careeragent.fyi/');
  assert.equal(canonicalUrl(SITE, '/extension', ''), 'https://careeragent.fyi/extension');
  assert.equal(canonicalUrl(SITE, '/jobs', ''), 'https://careeragent.fyi/jobs');
  assert.equal(canonicalUrl(SITE, '/jobs/abc123', '?q=go'), 'https://careeragent.fyi/jobs/abc123');
  assert.equal(canonicalUrl(SITE, '/companies/', ''), 'https://careeragent.fyi/companies');
  for (const p of ['analytics', 'open', 'status']) assert.equal(canonicalUrl(SITE, `/${p}`, '?city=Pune'), `https://careeragent.fyi/${p}`);
  assert.equal(canonicalUrl(SITE, '/about', ''), 'https://careeragent.fyi/about');
  // The static article pages (scripts/build-content.mjs) declare these same URLs.
  assert.equal(canonicalUrl(SITE, '/help/', ''), 'https://careeragent.fyi/help');
  assert.equal(canonicalUrl(SITE, '/blog/some-post', ''), 'https://careeragent.fyi/blog/some-post');
  assert.equal(canonicalUrl(SITE, '/docs/quickstart/', ''), 'https://careeragent.fyi/docs/quickstart');
});

test('For you and legacy ?job= links point at the posting page', () => {
  assert.equal(canonicalUrl(SITE, '/matches/abc123', ''), 'https://careeragent.fyi/jobs/abc123');
  assert.equal(canonicalUrl(SITE, '/jobs', '?job=abc123'), 'https://careeragent.fyi/jobs/abc123');
});

test('a company page keeps its company, other filters drop', () => {
  assert.equal(canonicalUrl(SITE, '/jobs', '?company=Acme%20Inc&date=week'), 'https://careeragent.fyi/jobs?company=Acme%20Inc');
  assert.equal(canonicalUrl(SITE, '/jobs', '?q=go&country=IN'), 'https://careeragent.fyi/jobs');
});

test('personal pages get no canonical', () => {
  for (const p of ['/matches', '/profile', '/pipeline', '/settings', '/account', '/drafts', '/welcome']) assert.equal(canonicalUrl(SITE, p, ''), null);
});

test('skill x city landing pages are their own canonical', () => {
  assert.equal(canonicalUrl(SITE, '/jobs/react/bengaluru', ''), 'https://careeragent.fyi/jobs/react/bengaluru');
});

test('job, company and skill pages point at the crawler pages when a jobs host is given', () => {
  const J = 'https://jobs.careeragent.fyi/';
  assert.equal(canonicalUrl(SITE, '/jobs/abc', '?q=go', J), 'https://jobs.careeragent.fyi/j/abc');
  assert.equal(canonicalUrl(SITE, '/matches/abc', '', J), 'https://jobs.careeragent.fyi/j/abc');
  assert.equal(canonicalUrl(SITE, '/companies/acme', '', J), 'https://jobs.careeragent.fyi/c/acme');
  assert.equal(canonicalUrl(SITE, '/skills/react', '', J), 'https://jobs.careeragent.fyi/s/react');
  assert.equal(canonicalUrl(SITE, '/jobs/react/pune', '', J), 'https://careeragent.fyi/jobs/react/pune');
  assert.equal(canonicalUrl(SITE, '/jobs', '', J), 'https://careeragent.fyi/jobs');
});
