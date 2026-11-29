// CAREERAGENT_FIXTURE_ORIGIN (offline tests, self-host smoke test): only the Greenhouse and Lever board APIs are re-pointed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureUrl } from '../../sources/providers/_http.mjs';

test('fixtureUrl maps the two board APIs onto the fixture origin and nothing else', () => {
  const o = 'http://127.0.0.1:8765/';
  assert.equal(fixtureUrl('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true', o),
    'http://127.0.0.1:8765/boards-api.greenhouse.io/v1/boards/acme/jobs?content=true');
  assert.equal(fixtureUrl('https://api.lever.co/v0/postings/globex', o), 'http://127.0.0.1:8765/api.lever.co/v0/postings/globex');
  assert.equal(fixtureUrl('https://jobs.example.com/x', o), null);
  assert.equal(fixtureUrl('https://api.lever.co/v0/postings/globex', ''), null, 'unset = no effect');
});
