import { collectQuestions, readValue } from './fields';
import { canonicalKey, isBankKey, isConsentOptions, isEeoKey, PROFILE_KEYS } from './canonical';
import { normalizeQuestion } from '../answers';

/** Contact details live in the profile; the bank never keeps a copy. */
const CONTACT = new Set(['firstName', 'lastName', 'fullName', 'email', 'phone', 'linkedinUrl', 'githubUrl', 'portfolioUrl', 'website', 'resume', 'coverLetter', 'saved:worked_here_before']);
const TEXT_KINDS = new Set(['text', 'number', 'textarea']);

/**
 * What the user answered on this form, read at submit, as answer-bank entries: by canonical key where the bank reuses
 * answers by key (how-heard, office in <city>, skill years, EEO choices), else by the exact question. Consent and
 * acknowledgements are never kept; nor is anything the profile already answers in a text box, or a cover letter.
 */
export function answersToLearn(doc: Document, labelKeys: Record<string, string> = {}): Array<{ question: string; answer: string; key: string | null }> {
  const out: Array<{ question: string; answer: string; key: string | null }> = [];
  for (const q of collectQuestions(doc)) {
    if (!q.label || /cover letter/i.test(q.label)) continue;
    const answer = readValue(q);
    if (!answer) continue;
    const key = canonicalKey(q.label) ?? (labelKeys[normalizeQuestion(q.label)] || null);
    if (key === 'consent' || isConsentOptions(q.options) || (key && CONTACT.has(key))) continue;
    if (key && PROFILE_KEYS.has(key) && TEXT_KINDS.has(q.kind)) continue;
    // A lone "I agree"-style checkbox is consent whatever its label says.
    if (q.kind === 'checkbox' && q.controls.length === 1 && !isEeoKey(key)) continue;
    out.push({ question: q.label, answer, key: key && isBankKey(key) ? key : null });
  }
  return out;
}
