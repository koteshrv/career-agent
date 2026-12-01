import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECT_LIMIT, fitNote, greet, personName, isLinkedInPeople, withAsk } from '../src/lib/referral';
import type { TrackedApplication } from '../src/types';

const app = (o: Partial<TrackedApplication> = {}): TrackedApplication => ({ id: '1', company: 'Accenture', title: 'AI / ML Engineer', url: 'https://x/1', status: 'SAVED', appliedDate: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...o });

describe('referral notes', () => {
  it('keeps a short note and cuts a long one at a sentence', () => {
    assert.equal(CONNECT_LIMIT, 200);
    assert.equal(fitNote('Short.'), 'Short.');
    const long = `${'A sentence here. '.repeat(30)}`;
    const defaultOut = fitNote(long);
    assert.ok(defaultOut.length <= 200 && defaultOut.endsWith('.'));
    const out = fitNote(long, 100);
    assert.ok(out.length <= 100 && out.endsWith('.'));
  });
  it('cuts at a word when there is no sentence end', () => {
    const out = fitNote('word '.repeat(100), 50);
    assert.ok(out.length <= 50 && !out.endsWith(' '));
  });
  it('names the person in the greeting', () => {
    assert.equal(greet('Hi, I saw the role.', 'Priya'), 'Hi Priya, I saw the role.');
    assert.equal(greet('Hi, x', ''), 'Hi, x');
  });
  it('reads the name from the dialog title', () => {
    assert.equal(personName('Invite Priya Shah to connect'), 'Priya Shah');
    assert.equal(personName('  Priya   Shah (She/Her) '), 'Priya Shah');
  });
  it('recognises LinkedIn people pages only', () => {
    assert.ok(isLinkedInPeople('https://www.linkedin.com/in/priya/'));
    assert.ok(isLinkedInPeople('https://www.linkedin.com/search/results/people/?keywords=x'));
    assert.ok(!isLinkedInPeople('https://www.linkedin.com/jobs/view/1'));
    assert.ok(!isLinkedInPeople('https://evil.com/in/x'));
  });
  it('writes the ask on the tracked job, follow-up in 5 days', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const out = withAsk([app()], { title: 'AI / ML Engineer', company: 'accenture', url: '' }, 'Priya Shah', now)!;
    assert.equal(out[0].contactName, 'Priya Shah');
    assert.match(out[0].notes!, /Asked Priya Shah for a referral on 2026-12-01/);
    assert.equal(out[0].followUpDate, '2026-12-06T00:00:00.000Z');
    assert.equal(withAsk([app()], { title: 'Other', company: 'Other', url: '' }, 'P', now), null);
  });
});
