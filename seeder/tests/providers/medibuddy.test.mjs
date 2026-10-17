import test from 'node:test';
import assert from 'node:assert/strict';
import medibuddy, { parseMedibuddyRows } from '../../sources/providers/medibuddy.mjs';

test('id and explicit-only detect', () => {
  assert.equal(medibuddy.id, 'medibuddy');
  assert.ok(medibuddy.detect({ provider: 'medibuddy' })?.url);
  assert.equal(medibuddy.detect({ careers_url: 'https://hire.medibuddy.in/careers/' }), null);
  assert.equal(medibuddy.detect(null), null);
});

test('normalizes rows to /careers/<slug> and skips rows without title or slug', () => {
  const jobs = parseMedibuddyRows({ data: [
    { title: ' SDE I Frontend ', slug: 'sde-i-frontend-eok25z', location: 'Indore ' },
    { title: 'No slug' },
    { slug: 'no-title' },
  ] }, 'Acme');
  assert.deepEqual(jobs, [{
    title: 'SDE I Frontend',
    url: 'https://hire.medibuddy.in/careers/sde-i-frontend-eok25z',
    company: 'Acme',
    location: 'Indore',
  }]);
});

test('null is empty; a wrong envelope throws', () => {
  assert.deepEqual(parseMedibuddyRows(null, 'Acme'), []);
  assert.throws(() => parseMedibuddyRows({ rows: [] }, 'Acme'), /expected data/);
});
