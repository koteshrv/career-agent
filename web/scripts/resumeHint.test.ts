import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowResumeHint, checkHasResume } from '../src/lib/resumeHint.ts';

test('checkHasResume identifies existing resumes from various sources', () => {
  assert.equal(checkHasResume(null), false);
  assert.equal(checkHasResume({}), false);
  assert.equal(checkHasResume({ resumeFileName: 'resume.pdf' }), true);
  assert.equal(checkHasResume({ resumeFileName: '   ' }), false);
  assert.equal(checkHasResume({ resumeText: 'John Doe, Software Engineer...' }), true);
  assert.equal(checkHasResume({ resumeText: '   ' }), false);
  assert.equal(checkHasResume({ hasStoredResumes: true }), true);
  assert.equal(checkHasResume({ hasStoredResumes: false }), false);
  assert.equal(checkHasResume({ profileReady: true }), true);
  assert.equal(checkHasResume({ profileReady: false }), false);
});

test('shouldShowResumeHint hides when user is signed out', () => {
  assert.equal(shouldShowResumeHint({ hasResume: false, isSignedIn: false }), false);
  assert.equal(shouldShowResumeHint({ hasResume: false }), false);
  assert.equal(shouldShowResumeHint({ hasResume: false, isSignedIn: false }), false);
  assert.equal(shouldShowResumeHint({ hasResume: true, isSignedIn: false }), false);
});

test('shouldShowResumeHint hides when a resume exists', () => {
  assert.equal(shouldShowResumeHint({ hasResume: true, isSignedIn: true }), false);
  assert.equal(shouldShowResumeHint({ hasResume: true, isSignedIn: true }), false);
});

test('shouldShowResumeHint shows only when signed in and no resume exists', () => {
  assert.equal(shouldShowResumeHint({ hasResume: false, isSignedIn: true }), true);
});
