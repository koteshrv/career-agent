import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIndianDate, isOpen, findCity, isTechPost, isNotAnOpening, filterTech } from '../../sources/providers/_india-gov.mjs';

test('parseIndianDate: day-first numeric, month names, junk → undefined', () => {
  assert.equal(parseIndianDate('09-11-2026'), Date.UTC(2026, 10, 9));
  assert.equal(parseIndianDate('9/11/2026'), Date.UTC(2026, 10, 9));
  assert.equal(parseIndianDate('24.10.2026'), Date.UTC(2026, 9, 24));
  assert.equal(parseIndianDate('07-Oct-2026'), Date.UTC(2026, 9, 7));
  assert.equal(parseIndianDate(' July 27,\n 2026 '), Date.UTC(2026, 6, 27));
  assert.equal(parseIndianDate('Sept 15,2026'), Date.UTC(2026, 8, 15));
  for (const bad of ['', null, undefined, '31-02-2026', '13-13-2026', 'N/A', 'Smarch 3, 2026']) assert.equal(parseIndianDate(bad), undefined, String(bad));
});

test('isOpen: closing day still counts; no deadline → 60-day window; no dates → closed', () => {
  const now = Date.UTC(2026, 9, 18, 12);
  assert.equal(isOpen({ closingAt: Date.UTC(2026, 9, 18) }, now), true);
  assert.equal(isOpen({ closingAt: Date.UTC(2026, 9, 17) }, now), false);
  assert.equal(isOpen({ postedAt: Date.UTC(2026, 8, 1) }, now), true);
  assert.equal(isOpen({ postedAt: Date.UTC(2026, 6, 1) }, now), false);
  assert.equal(isOpen({}, now), false);
});

test('findCity / isTechPost / isNotAnOpening', () => {
  assert.equal(findCity('Liquid Propulsion Systems Centre (LPSC) , Valiamala'), 'Thiruvananthapuram');
  assert.equal(findCity('Avionics Division, Hyderabad'), 'Hyderabad');
  assert.equal(findCity('Corporate Office'), 'India');
  assert.ok(isTechPost("Scientist/Engineer 'SC'"));
  assert.ok(isTechPost('GM & CHIEF-AI-OFFICER'));
  assert.ok(!isTechPost('Medical Officer - SD'));
  assert.ok(!isTechPost('Business Development Executive'));
  assert.ok(isNotAnOpening('List of candidates shortlisted for interview'));
  assert.ok(!isNotAnOpening('Walk-In Interview for Various Positions'));
});

test('filterTech honours all_posts', () => {
  const jobs = [{ title: 'Software Engineer' }, { title: 'Cook' }];
  assert.deepEqual(filterTech('x', {}, jobs).map((j) => j.title), ['Software Engineer']);
  assert.equal(filterTech('x', { all_posts: true }, jobs).length, 2);
});
