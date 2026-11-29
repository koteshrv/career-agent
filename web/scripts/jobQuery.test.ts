import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countLine, countText, countUrl, jobsParams, listUrl, pageFilters, splitQueryPills, joinQueryPills, normalizeQuery } from '../src/lib/jobQuery.ts';

const f = (qs: string, implicit = '') => pageFilters(new URLSearchParams(qs), implicit);

test('splitQueryPills treats multi-word phrases as one pill and splits by commas outside quotes', () => {
  assert.deepEqual(splitQueryPills('azure apim'), ['azure apim']);
  assert.deepEqual(splitQueryPills('azure apim, python'), ['azure apim', 'python']);
  assert.deepEqual(splitQueryPills('"azure apim"'), ['"azure apim"']);
  assert.deepEqual(splitQueryPills('"azure, apim", python'), ['"azure, apim"', 'python']);
  assert.deepEqual(splitQueryPills(''), []);
});

test('joinQueryPills joins pills with comma space', () => {
  assert.equal(joinQueryPills(['azure apim']), 'azure apim');
  assert.equal(joinQueryPills(['azure apim', 'python']), 'azure apim, python');
  assert.equal(joinQueryPills(['"azure apim"']), '"azure apim"');
});

test('q preserves multi-word terms and separates comma-delimited terms outside quotes', () => {
  assert.equal(jobsParams(f('q=azure apim')).get('q'), 'azure apim');
  assert.equal(jobsParams(f('q=azure, apim')).get('q'), 'azure, apim');
  assert.equal(jobsParams(f('q=  azure   apim  ')).get('q'), 'azure apim');
  assert.equal(jobsParams(f('q=azure apim, python')).get('q'), 'azure apim, python');
  const p = jobsParams(f('q=azure apim python'));
  assert.deepEqual([...p.keys()], ['q']);
  assert.equal(jobsParams(f('')).has('q'), false);
});

test('q preserves quotes and leading minus as typed for Meilisearch', () => {
  assert.equal(jobsParams(f('q="azure apim"')).get('q'), '"azure apim"');
  assert.equal(jobsParams(f('q="azure apim" -intern')).get('q'), '"azure apim" -intern');
  assert.equal(jobsParams(f('q=-contract python')).get('q'), '-contract python');
  assert.equal(jobsParams(f('q="staff software engineer" pune -sales')).get('q'), '"staff software engineer" pune -sales');
  assert.equal(jobsParams(f('q="azure, apim"')).get('q'), '"azure, apim"');
});

test('skills never reach q or `skills`; only the explicit must-have control sends must_skills', () => {
  const p = jobsParams(f('q=azure apim&must_skills=python,github actions'));
  assert.equal(p.get('q'), 'azure apim');
  assert.equal(p.get('must_skills'), 'python,github actions');
  assert.equal(p.has('skills'), false);
  // An old link's `skills` is not a filter any more.
  assert.equal(jobsParams(f('q=react&skills=react')).has('skills'), false);
  assert.equal(jobsParams(f('q=react&skills=react')).get('q'), 'react');
});

test('only what the user set (and the visible default country) is sent', () => {
  assert.equal(jobsParams(f('')).toString(), '');
  assert.equal(jobsParams(f('q=go', 'IN')).get('country'), 'IN');
  assert.equal(jobsParams(f('q=go&country=US', 'IN')).get('country'), 'US');
  assert.equal(jobsParams(f('q=go&anywhere=1', 'IN')).has('country'), false);
  assert.equal(jobsParams(f('q=go&anywhere=1', 'IN')).get('anywhere'), '1');
  const all = jobsParams(f('q=go&company=Acme&date=week&workplace_type=remote&yoe_min=3&yoe_max=5&cities=Pune'));
  assert.equal(all.get('company'), 'Acme');
  assert.equal(all.get('posted_within_days'), '7');
  assert.equal(all.get('workplace_type'), 'remote');
  assert.equal(all.get('yoe_min'), '3');
  assert.equal(all.get('location'), 'Pune');
  assert.equal(jobsParams(f('cities=Pune,Mumbai')).has('location'), false);
});

test('the dialog count and the results list use the same params, so they cannot differ', () => {
  const sp = 'q=azure apim&cities=Pune&yoe_min=3&must_skills=python&workplace_type=remote';
  const list = new URL('http://x' + listUrl(f(sp, 'IN'), { sort: 'match', limit: '50', offset: '0' }));
  const count = new URL('http://x' + countUrl(f(sp, 'IN')));
  for (const k of ['sort', 'limit', 'offset']) { list.searchParams.delete(k); count.searchParams.delete(k); }
  assert.equal(count.search, list.search);
  assert.equal(new URL('http://x' + countUrl(f(sp, 'IN'))).searchParams.get('limit'), '1');
});

test('the count shows 1,000+ when the API capped it', () => {
  assert.equal(countText(1000, true), '1,000+');
  assert.equal(countText(1234567, false), '12,34,567');
  assert.equal(countText(11), '11');
});

import { profilePlace, placeRank } from '../src/lib/jobQuery.ts';

test('search-default locations count for the profile place (ordering only, never a filter)', () => {
  assert.deepEqual(profilePlace({ preferredCities: ['Pune'] }, { location: '' }), { country: 'IN', cities: ['Pune'], remoteOnly: false });
  assert.deepEqual(profilePlace({}, { location: 'Remote' }), { country: '', cities: [], remoteOnly: true });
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

import { openToAllows } from '../src/lib/jobQuery.ts';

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

test('countLine never undercounts loaded rows and says what the depth means', () => {
  assert.equal(countLine(40, { loaded: 61 }, 'matches'), '61 matches');
  assert.equal(countLine(1000, { capped: true, depth: 100 }, 'jobs'), '1,000+ jobs, showing the first 100, refine your search to narrow it');
});
