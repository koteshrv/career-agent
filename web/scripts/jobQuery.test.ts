import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobsParams } from '../src/lib/jobQuery.ts';

const none = { q: '', company: '', date: '', country: '', workplace: '' };
const d = { roles: 'Backend Engineer, Cloud Engineer', keywords: 'Go', excludes: 'Intern', location: '' };

test('For you searches the target roles as alternatives', () => {
  const p = jobsParams('matches', none, d);
  assert.equal(p.get('q'), 'Backend Engineer, Cloud Engineer');
  assert.equal(p.get('match'), 'any');
  assert.equal(p.get('exclude'), 'Intern');
});

test('a typed search keeps the default (all terms)', () => {
  assert.equal(jobsParams('matches', { ...none, q: 'go, kafka' }, d).get('match'), null);
  assert.equal(jobsParams('all', { ...none, q: 'go, kafka' }, d).get('match'), null);
});
