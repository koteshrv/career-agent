import type { SavedAnswer } from '../types';
import { canonicalKey, isBankKey, isEeoKey } from './autofill/canonical';

/**
 * The answer bank: answers the user gave once, reused when the same thing is asked again. Two ways to match, both
 * exact: by canonical key ("source_how_heard" covers "How did you hear about us?" and "How did you learn about this
 * job?"), or by the exact question after normalizing case and punctuation. There is no similarity matching: it once
 * reused a current CTC for an expected CTC, and a location for a compensation question.
 *
 * Storage: canonical answers live under "key:<key>", the rest under the normalized question.
 */

export function normalizeQuestion(q: string): string {
  return q
    .toLowerCase()
    .replace(/\(\s*(optional|required)\s*\)|\*+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ (optional|required)$/, '')
    .slice(0, 200);
}

export const bankRecordKey = (key: string) => `key:${key}`;

/** Where an answer to this question is stored: its canonical key when the bank reuses it by key, else the question. */
export function bankKeyFor(question: string, key: string | null = canonicalKey(question)): string {
  return key && isBankKey(key) ? bankRecordKey(key) : normalizeQuestion(question);
}

/** The saved answer for a canonical key. */
export function findByKey(answers: Record<string, SavedAnswer>, key: string | null): SavedAnswer | null {
  return (key && isBankKey(key) && answers[bankRecordKey(key)]) || null;
}

/** The saved answer for this exact question (normalized). */
export function findByLabel(answers: Record<string, SavedAnswer>, question: string): SavedAnswer | null {
  const n = normalizeQuestion(question);
  if (!n) return null;
  if (answers[n]) return answers[n];
  // Entries saved under an older normalization.
  return Object.entries(answers).find(([k, a]) => !k.startsWith('key:') && normalizeQuestion(a.question) === n)?.[1] ?? null;
}

/** By canonical key first, then by the exact question. EEO answers only ever by their exact key; consent never. */
export function findSavedAnswer(answers: Record<string, SavedAnswer>, question: string, key: string | null = canonicalKey(question)): SavedAnswer | null {
  if (key === 'consent') return null;
  const byKey = findByKey(answers, key);
  if (byKey || isEeoKey(key)) return byKey;
  return findByLabel(answers, question);
}
