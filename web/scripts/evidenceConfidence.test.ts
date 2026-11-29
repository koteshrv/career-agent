import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEvidenceConfidence } from '../src/lib/evidenceConfidence.ts';

test('derives strong evidence when 3 or more criteria/requirements match', () => {
  const result = getEvidenceConfidence({
    matches: ['5+ years React', 'TypeScript experience', 'RESTful API design'],
    gaps: ['GraphQL'],
  });
  assert.equal(result.level, 'strong');
  assert.equal(result.label, 'Strong evidence');
  assert.equal(result.detail, '3 matched requirements');
  assert.equal(result.count, 3);
});

test('derives partial evidence when 1 or 2 requirements match', () => {
  const one = getEvidenceConfidence({
    matches: ['React'],
    gaps: ['Python', 'Docker'],
  });
  assert.equal(one.level, 'partial');
  assert.equal(one.label, 'Partial evidence');
  assert.equal(one.detail, '1 matched requirement');
  assert.equal(one.count, 1);

  const two = getEvidenceConfidence({
    matches: ['React', 'TypeScript'],
    gaps: [],
  });
  assert.equal(two.level, 'partial');
  assert.equal(two.label, 'Partial evidence');
  assert.equal(two.detail, '2 matched requirements');
  assert.equal(two.count, 2);
});

test('derives thin evidence when 0 requirements match and gaps exist', () => {
  const result = getEvidenceConfidence({
    matches: [],
    gaps: ['Kubernetes', 'Go'],
  });
  assert.equal(result.level, 'thin');
  assert.equal(result.label, 'Thin evidence');
  assert.equal(result.detail, '0 matched requirements (2 gaps)');
  assert.equal(result.count, 0);
});

test('derives evidence from estimate skills_matched / skills_total when evaluation matches absent', () => {
  const strong = getEvidenceConfidence(null, {
    skills_matched: 5,
    skills_total: 6,
  });
  assert.equal(strong.level, 'strong');
  assert.equal(strong.label, 'Strong evidence');
  assert.equal(strong.detail, '5 of 6 skills matched');

  const partial = getEvidenceConfidence(null, {
    skills_matched: 2,
    skills_total: 5,
  });
  assert.equal(partial.level, 'partial');
  assert.equal(partial.label, 'Partial evidence');
  assert.equal(partial.detail, '2 of 5 skills matched');

  const thin = getEvidenceConfidence(null, {
    skills_matched: 0,
    skills_total: 4,
  });
  assert.equal(thin.level, 'thin');
  assert.equal(thin.label, 'Thin evidence');
  assert.equal(thin.detail, '0 of 4 skills matched');
});

test('derives evidence from estimate skills_have array when counts are not explicit', () => {
  const strong = getEvidenceConfidence(null, {
    skills_have: ['Python', 'Django', 'PostgreSQL', 'Docker'],
  });
  assert.equal(strong.level, 'strong');
  assert.equal(strong.detail, '4 matched skills');

  const partial = getEvidenceConfidence(null, {
    skills_have: ['Python'],
  });
  assert.equal(partial.level, 'partial');
  assert.equal(partial.detail, '1 matched skill');
});

test('derives partial evidence from summary reason when no itemized matches are present', () => {
  const result = getEvidenceConfidence({
    reason: 'Strong background in web development and full-stack architecture.',
  });
  assert.equal(result.level, 'partial');
  assert.equal(result.label, 'Partial evidence');
  assert.equal(result.detail, 'Based on evaluation summary');
});

test('conservative fallback to thin evidence when no data exists', () => {
  const result = getEvidenceConfidence(null, null);
  assert.equal(result.level, 'thin');
  assert.equal(result.label, 'Thin evidence');
  assert.equal(result.detail, 'Limited evidence data returned');
});
