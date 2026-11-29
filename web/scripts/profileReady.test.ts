import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROFILE, profileReadyForAi } from '../src/types/profile.ts';

test('AI actions need experience, a summary, or skills with a headline', () => {
  const exp = { id: 'e', company: '', role: '', startDate: '', endDate: '', current: false, description: '' };
  assert.equal(profileReadyForAi(DEFAULT_PROFILE), false);
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, firstName: 'Asha', email: 'a@b.co', resumeFileName: 'cv.pdf' }), false);
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, experiences: [exp] }), false, 'a blank experience row is not experience');
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, skills: ['Go'] }), false, 'skills alone say nothing about the role');
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, summary: '  ' }), false);
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, experiences: [{ ...exp, role: 'Backend engineer' }] }), true);
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, summary: 'Five years of payments backends.' }), true);
  assert.equal(profileReadyForAi({ ...DEFAULT_PROFILE, skills: ['Go'], headline: 'Backend engineer' }), true);
});
