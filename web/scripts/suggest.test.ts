import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSuggestions, exactCompany, moveActive, suggestUrl, suggestionQuery } from '../src/lib/suggest.ts';

test('suggestUrl: nothing under 2 characters, trimmed, country only when valid', () => {
  assert.equal(suggestUrl(' a '), null);
  assert.equal(suggestUrl('react  dev'), '/v1/jobs/suggest?q=react+dev');
  assert.equal(suggestUrl('java', 'in'), '/v1/jobs/suggest?q=java&country=IN');
  assert.equal(suggestUrl('java', 'india'), '/v1/jobs/suggest?q=java');
});

test('cleanSuggestions drops anything off-shape', () => {
  assert.deepEqual(cleanSuggestions({ suggestions: [{ type: 'title', text: 'Data Engineer' }, { type: 'job', text: 'x' }, { type: 'company', text: ' ' }, null, { type: 'company' }] }), [{ type: 'title', text: 'Data Engineer' }]);
  assert.deepEqual(cleanSuggestions(null), []);
  assert.deepEqual(cleanSuggestions({ suggestions: 'x' }), []);
});

test('moveActive wraps through the box (-1)', () => {
  assert.equal(moveActive(-1, 3, 'ArrowDown'), 0);
  assert.equal(moveActive(2, 3, 'ArrowDown'), -1);
  assert.equal(moveActive(-1, 3, 'ArrowUp'), 2);
  assert.equal(moveActive(0, 3, 'ArrowUp'), -1);
  assert.equal(moveActive(0, 0, 'ArrowDown'), -1);
});

test('suggestionQuery removes commas', () => {
  assert.equal(suggestionQuery('Software Engineer, Backend'), 'Software Engineer Backend');
});

test('exactCompany: only a company suggestion equal to the text, ignoring case', () => {
  const o = [{ type: 'title' as const, text: 'Stripe Engineer' }, { type: 'company' as const, text: 'Stripe' }];
  assert.equal(exactCompany(' stripe ', o), 'Stripe');
  assert.equal(exactCompany('stripe engineer', o), null);
  assert.equal(exactCompany('', o), null);
});
