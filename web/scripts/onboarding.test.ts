import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headlineTitle, stripPlace } from '../src/lib/onboarding.ts';

test('stripPlace drops a trailing place that is the profile location', () => {
  assert.equal(stripPlace('Platform Engineer Hyderabad', 'Hyderabad, India'), 'Platform Engineer');
  assert.equal(stripPlace('Platform Engineer, Hyderabad', 'Hyderabad'), 'Platform Engineer');
  assert.equal(stripPlace('Platform Engineer - Hyderabad', 'Hyderabad'), 'Platform Engineer');
});

test('stripPlace leaves other roles alone', () => {
  assert.equal(stripPlace('Platform Engineer', 'Hyderabad'), 'Platform Engineer');
  assert.equal(stripPlace('Hyderabad', 'Hyderabad'), 'Hyderabad');
  assert.equal(stripPlace('Pune Engineer', 'Pune'), 'Pune Engineer');
  assert.equal(stripPlace('Engineer', null), 'Engineer');
});

test('headlineTitle keeps only the title of a headline', () => {
  assert.equal(headlineTitle('API & Cloud Platform Engineer | Azure API Management · Apigee | Kubernetes · Python'), 'API & Cloud Platform Engineer');
  assert.equal(headlineTitle('Backend Engineer · Go'), 'Backend Engineer');
  assert.equal(headlineTitle('Senior Software Engineer'), 'Senior Software Engineer');
  assert.equal(headlineTitle(undefined), '');
});
