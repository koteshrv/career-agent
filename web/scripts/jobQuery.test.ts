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

import { profilePlace, placeRank } from '../src/lib/jobQuery.ts';

test('For you asks the API for the one preferred city, in India', () => {
  const place = profilePlace({ preferredCities: ['Pune'] }, { location: '' });
  assert.deepEqual(place, { country: 'IN', cities: ['Pune'], remoteOnly: false });
  const p = jobsParams('matches', none, d, place);
  assert.equal(p.get('location'), 'Pune, India');
  assert.equal(p.get('country'), null);
});

test('several cities, or a city spelled two ways, ask for the country', () => {
  assert.equal(jobsParams('matches', none, d, profilePlace({ preferredCities: ['Pune', 'Hyderabad'] }, { location: '' })).get('country'), 'IN');
  const blr = jobsParams('matches', none, d, profilePlace({ currentCity: 'Bengaluru' }, { location: '' }));
  assert.equal(blr.get('country'), 'IN');
  assert.equal(blr.get('location'), null);
});

test('the page country filter and Jobs ignore the profile place', () => {
  const place = profilePlace({ preferredCities: ['Pune'] }, { location: '' });
  assert.equal(jobsParams('matches', { ...none, country: 'US' }, d, place).get('location'), null);
  assert.equal(jobsParams('all', none, d, place).get('location'), null);
});

test('search-default locations count, remote-only asks for remote', () => {
  const place = profilePlace({}, { location: 'Remote' });
  assert.deepEqual(place, { country: '', cities: [], remoteOnly: true });
  assert.equal(jobsParams('matches', none, d, place).get('workplace_type'), 'remote');
  assert.deepEqual(profilePlace({}, { location: 'Remote, Chennai' }).cities, ['Chennai']);
});

test('placeRank puts the user city first and abroad last', () => {
  const place = profilePlace({ preferredCities: ['Bengaluru'] }, { location: '' });
  assert.equal(placeRank({ location: 'Bangalore, Karnataka', country_code: 'IN' }, place), 2);
  assert.equal(placeRank({ location: 'Pune', country_code: 'IN' }, place), 1);
  assert.equal(placeRank({ location: 'Remote', country_code: null }, place), 1);
  assert.equal(placeRank({ location: 'Austin, TX', country_code: 'US' }, place), 0);
  assert.equal(placeRank({ location: 'London', country_code: null }, place), 0);
});
