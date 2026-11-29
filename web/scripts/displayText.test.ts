import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prettyCompany, prettyTitle } from '../src/lib/displayText.ts';

test('prettyTitle turns ATS underscores into spaces', () => {
  assert.equal(prettyTitle('IN_Senior Associate_– Data Engineer _GCC_Advisory_Gurgaon'), 'IN Senior Associate – Data Engineer GCC Advisory Gurgaon');
  assert.equal(prettyTitle('Backend Engineer, Payments'), 'Backend Engineer, Payments');
});

test('prettyCompany drops a trailing ATS tag and keeps a real bracket', () => {
  assert.equal(prettyCompany('Pwc (Nonpublic Postings)'), 'Pwc');
  assert.equal(prettyCompany('Cisco (cisco)'), 'Cisco');
  assert.equal(prettyCompany('TJX (jobs.tjx.com)'), 'TJX');
  assert.equal(prettyCompany('Acme (India)'), 'Acme (India)');
  assert.equal(prettyCompany('Stripe'), 'Stripe');
});
