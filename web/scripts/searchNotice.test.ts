import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchNotice } from '../src/lib/searchNotice.ts';

test('all-words matches and an API without `search` show nothing', () => {
  assert.equal(searchNotice(undefined), null);
  assert.equal(searchNotice({ mode: 'all', terms: [{ term: 'react', jobs: 90 }] }), null);
});

test('partial: one calm line naming every searched word', () => {
  const n = searchNotice({ mode: 'partial', terms: [{ term: 'azure', jobs: 120 }, { term: 'apim', jobs: 8 }], expanded: [{ from: 'apim', to: 'azure api management' }] });
  assert.equal(n?.line, 'No job has all of: azure, apim. Showing jobs with some of them.');
  assert.deepEqual(n?.suggestions, []);
});

test('none: no line, up to four alternatives to click', () => {
  const n = searchNotice({ mode: 'none', terms: [], suggestions: ['azure', 'azure api management', 'apim', 'a', 'b'] });
  assert.equal(n?.line, '');
  assert.deepEqual(n?.suggestions, ['azure', 'azure api management', 'apim', 'a']);
  assert.deepEqual(searchNotice({ mode: 'none' })?.suggestions, []);
});
