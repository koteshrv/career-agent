import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ncs, { parseNcsCards } from '../../sources/providers/ncs.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/ncs-listing-cards.json', import.meta.url), 'utf8'));
const CARDS = FIXTURE.cards;
// Fixture "now": 18 Nov 2026, when the cards were captured.
const NOW = Date.UTC(2026, 10, 18, 6);
const DAY = 86_400_000;

test('ncs: id and detect', () => {
  assert.equal(ncs.id, 'ncs');
  assert.ok(ncs.detect({ provider: 'ncs' })?.url);
  assert.ok(ncs.detect({ careers_url: 'https://ncs.gov.in/job-listing?isGovernmentJob=true' })?.url);
  assert.equal(ncs.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(ncs.detect(null), null);
});

test('ncs: fixture cards give one job each, with employer, IN and a listing link', () => {
  const jobs = parseNcsCards(CARDS, NOW);
  assert.equal(CARDS.length, 29, 'fixture holds the 29 posts the listing reports');
  assert.equal(jobs.length, 29, 'all 29 are within the 6-month window');
  assert.equal(new Set(jobs.map((j) => j.url)).size, 29, 'one unique key per job');
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.ok(j.company.length > 0);
    assert.equal(j.closingAt, undefined, 'the listing shows no closing date');
    assert.match(j.url, /^https:\/\/ncs\.gov\.in\/job-listing\?isGovernmentJob=true&ncsJobKey=[0-9a-f]{16}$/);
    assert.doesNotMatch(j.description, /applicants/i, 'the applicant counter changes daily and is not stored');
  }
});

test('ncs: relative posted date becomes an epoch, "12 days ago" glued to the previous word still parses', () => {
  const jobs = parseNcsCards([{ title: 'T', employer: 'E Org', experience: '', description: 'd', text: 'Technical knowledge of relevant discipline12 days ago98 applicants' }], NOW);
  assert.equal(jobs[0].postedAt, NOW - 12 * DAY);
  const today = parseNcsCards([{ title: 'T', employer: 'E Org', text: 'Today 3 applicants' }], NOW);
  assert.equal(today[0].postedAt, NOW);
  const hours = parseNcsCards([{ title: 'T', employer: 'E Org', text: 'a day ago' }], NOW);
  assert.equal(hours[0].postedAt, NOW - DAY);
});

test('ncs: the 6-month cap closes listed jobs after 180 days from the posted date', () => {
  const card = (text) => [{ title: 'T', employer: 'E Org', text }];
  assert.equal(parseNcsCards(card('150 days ago'), NOW).length, 1);
  assert.equal(parseNcsCards(card('200 days ago'), NOW).length, 0);
});

test('ncs: cards without an employer are skipped; identical cards collapse to one job', () => {
  const card = { title: 'Clerk', employer: 'Org A', experience: '', description: 'same', text: '2 days ago' };
  const jobs = parseNcsCards([card, card, { title: 'No employer', employer: '', text: '1 day ago' }], NOW);
  assert.equal(jobs.length, 1);
});

test('ncs: fetch uses the rendered cards and caps the count', async () => {
  const jobs = await ncs.fetch({ now: NOW, max_notices: 5 }, { renderCards: async () => CARDS });
  assert.equal(jobs.length, 5);
});
