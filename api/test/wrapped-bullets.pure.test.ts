import { describe, it, expect } from 'vitest';
import { joinWrapped, normalizeResume, resumeFromProfile } from '../src/saas/resume';

// The shapes a PDF's text gives: one array item per printed line, real bullets marked with "–".
const lines = [
  'Payments Platform – Core APIs ( Mar 2022 – Present )',
  '– Designed a ledger service handling 4M transactions a day across 12 regions with idempotent writes',
  'and replayable events. Built a reconciliation job that cut manual fixes',
  'to under 10 a week',
  '– Rewrote the settlement pipeline in Go, cutting batch time and re-',
  'ducing failed runs by 60%',
  '– Shipped an end-',
  'to-end test harness for partner APIs',
  'Mobile team (Jan 2020 – Feb 2022)',
  '– Led the iOS release train',
  'Card issuing APIs, delivering 3 launches',
];

describe('joinWrapped', () => {
  it('joins the printed lines of a wrapped bullet back into one', () => {
    expect(joinWrapped(lines)).toEqual([
      'Payments Platform – Core APIs ( Mar 2022 – Present )',
      'Designed a ledger service handling 4M transactions a day across 12 regions with idempotent writes and replayable events. Built a reconciliation job that cut manual fixes to under 10 a week',
      'Rewrote the settlement pipeline in Go, cutting batch time and reducing failed runs by 60%',
      'Shipped an end-to-end test harness for partner APIs',
      'Mobile team (Jan 2020 – Feb 2022)',
      'Led the iOS release train Card issuing APIs, delivering 3 launches',
    ]);
  });

  it('leaves clean bullets alone, including ones that start in lower case', () => {
    const clean = ['Built the search service.', 'npm package with 2k weekly downloads', 'iOS app rewrite in SwiftUI'];
    expect(joinWrapped(clean)).toEqual(clean);
    expect(joinWrapped(joinWrapped(lines))).toEqual(joinWrapped(lines));
  });

  it('joins unmarked lines only on a joining word after an unfinished line', () => {
    expect(joinWrapped(['Cut cloud spend by 30%', 'across three accounts', 'Mentored four engineers.', 'and ran the on-call rota'])).toEqual([
      'Cut cloud spend by 30% across three accounts', 'Mentored four engineers.', 'and ran the on-call rota',
    ]);
  });

  it('repairs a stored resume when it is read, and an imported profile', () => {
    const r = normalizeResume({ name: 'A', experience: [{ company: 'Acme', title: 'Engineer', bullets: lines.slice(0, 6) }] });
    expect(r.experience[0].bullets).toHaveLength(3);
    const p = resumeFromProfile({ firstName: 'A', experiences: [{ company: 'Acme', role: 'Engineer', description: lines.slice(1, 6).join('\n') }] });
    expect(p.experience[0].bullets).toHaveLength(2);
  });
});
