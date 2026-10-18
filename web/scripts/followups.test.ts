import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameFromResume, nudgeEmail } from '../src/lib/followups.ts';

test('the resume name comes from its first line', () => {
  assert.equal(nameFromResume('Priya Sharma\npriya@example.com | +91 98765 43210\n'), 'Priya Sharma');
  assert.equal(nameFromResume('\\documentclass{article}\n\\begin{document}\n% header\n{\\Huge \\textbf{Arjun K. Rao}}\n\\end{document}'), 'Arjun K. Rao');
  assert.equal(nameFromResume('SUMMARY: 5 years building payments systems at scale'), '');
  assert.equal(nameFromResume(''), '');
});

test('the follow-up is signed with the profile name, else the resume name, never "Candidate"', () => {
  const app = { id: '1', company: 'Acme', title: 'SDE II', url: '', status: 'APPLIED', appliedDate: '2026-10-01T00:00:00Z' } as never;
  const blank = { firstName: '', lastName: '' };
  assert.match(nudgeEmail(app, { firstName: 'Meera', lastName: 'Iyer' }), /Meera Iyer$/);
  assert.match(nudgeEmail(app, blank, 'Ravi Kumar\nBengaluru'), /Ravi Kumar$/);
  assert.match(nudgeEmail(app, blank), /\[Your name\]$/);
});
