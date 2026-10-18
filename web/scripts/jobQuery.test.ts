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

import { openToAllows, openToCountries, DEFAULT_OPEN_TO } from '../src/lib/jobQuery.ts';

const fy = (openTo: Parameters<typeof openToCountries>[0], extra: Partial<{ cities: string[]; country: string }> = {}) =>
  jobsParams('matches', none, d, { country: '', cities: [], remoteOnly: false, openTo, ...extra });

test('Open to: India only searches as before (one city, or the country)', () => {
  assert.equal(fy(DEFAULT_OPEN_TO).getAll('country').join(), 'IN');
  assert.equal(fy(DEFAULT_OPEN_TO).get('remote'), null);
  assert.equal(fy(DEFAULT_OPEN_TO, { cities: ['Pune'], country: 'IN' }).get('location'), 'Pune, India');
  assert.equal(fy({ ...DEFAULT_OPEN_TO, remote: 'none' }).getAll('country').join(), 'IN');
});

test('Open to: relocation countries and remote reach become country= and remote=', () => {
  const p = fy({ india: true, remote: 'apac', relocate_countries: ['de', 'SG', 'IN'] }, { cities: ['Pune'], country: 'IN' });
  assert.deepEqual(p.getAll('country'), ['IN', 'DE', 'SG']);
  assert.equal(p.get('remote'), 'apac');
  assert.equal(p.get('location'), null); // a city would narrow the search to it; it only orders the list
  const abroad = fy({ india: false, remote: 'none', relocate_countries: ['AE'] });
  assert.deepEqual(abroad.getAll('country'), ['AE']);
  assert.equal(abroad.get('remote'), null);
  const remoteOnly = fy({ india: false, remote: 'worldwide', relocate_countries: [] });
  assert.deepEqual(remoteOnly.getAll('country'), []);
  assert.equal(remoteOnly.get('workplace_type'), 'remote');
  assert.equal(remoteOnly.get('remote'), 'worldwide');
  // The page's own country filter still wins.
  assert.deepEqual(jobsParams('matches', { ...none, country: 'US' }, d, { country: '', cities: [], remoteOnly: false, openTo: { india: true, remote: 'worldwide', relocate_countries: ['DE'] } }).getAll('country'), ['US']);
  // No openTo set: unchanged behaviour.
  assert.equal(jobsParams('matches', none, d, { country: '', cities: [], remoteOnly: false }).get('country'), null);
});

test('Open to filters postings in the browser for older APIs', () => {
  const o = { india: true, remote: 'apac' as const, relocate_countries: ['DE'] };
  assert.equal(openToAllows({ country_code: 'IN', workplace_type: 'onsite' }, o), true);
  assert.equal(openToAllows({ country_code: 'DE', workplace_type: 'onsite' }, o), true);
  assert.equal(openToAllows({ country_code: 'US', workplace_type: 'onsite' }, o), false);
  assert.equal(openToAllows({ country_code: 'SG', workplace_type: 'remote' }, o), true);
  assert.equal(openToAllows({ country_code: 'US', workplace_type: 'remote' }, o), false);
  assert.equal(openToAllows({ country_code: 'US', location: 'Remote, US' }, { ...o, remote: 'worldwide' }), true);
  assert.equal(openToAllows({ country_code: null, location: 'Somewhere' }, o), true);
  assert.equal(openToAllows({ country_code: 'IN', workplace_type: 'remote' }, { india: false, remote: 'india', relocate_countries: [] }), true);
  assert.equal(openToAllows({ country_code: 'IN', workplace_type: 'onsite' }, { india: false, remote: 'india', relocate_countries: [] }), false);
  // Nothing chosen at all: no restriction.
  assert.equal(openToAllows({ country_code: 'US' }, { india: false, remote: 'none', relocate_countries: [] }), true);
});
