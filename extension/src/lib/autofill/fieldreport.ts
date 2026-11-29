import type { CandidateProfile } from '../../types';
import { collectQuestions, deepQueryAll, isEmptyQuestion, type Question } from './fields';
import { canonicalKey, isConsentOptions, isEeoKey, PROFILE_KEYS } from './canonical';
import { answerFor, type FillContext } from './profile-fields';
import { detectQuestionText } from './questions';

/**
 * What autofill could not fill, as a report the owner can read to improve the rules (POST /v1/extension/field-reports,
 * sent unless the user turned "Help improve autofill" off; on by default). Structure only: the question text, the control's
 * attributes, its option labels, the page's host and a path with query, fragment and id-like segments removed. Never a
 * value, nothing the user typed, nothing from the profile, the resume or the answer bank. The API cleans it again.
 */
export type ReportReason = 'ai_mapped' | 'no_match' | 'no_profile_value' | 'widget_unsupported' | 'upload_blocked' | 'needs_ai' | 'needs_user';

export interface FieldReport {
  ats: string;
  host: string;
  path: string;
  label: string;
  /** The canonical key the question mapped to, '' for none. */
  canonical: string;
  reason: ReportReason;
  field: { type: string; tag: string; role: string; autocomplete: string; name: string; id: string; required: boolean; options?: string[] };
}

const idLike = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /\d{4,}/.test(s) || (s.length >= 16 && /\d/.test(s)) || (s.length >= 20 && /^[A-Za-z0-9_-]+$/.test(s));

/** The URL's path without query and fragment; at most 4 segments, id-like ones as ":id" (same rule as the API). */
export function cleanPath(url: string): string {
  let path = url;
  try { path = new URL(url).pathname; } catch {}
  const segs = path.split(/[?#]/)[0].split('/').filter(Boolean).slice(0, 4).map((s) => (idLike(s) ? ':id' : s.slice(0, 40).toLowerCase()));
  return `/${segs.join('/')}`;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** An email address or a long digit run is a value, not a question: such a label is not reported. */
const looksPersonal = (s: string) => /[^\s@]+@[^\s@]+\.[^\s@]+|\d{7,}/.test(s);

export function describe(el: Element, label: string, required: boolean, options: string[], canonical: string, reason: ReportReason, ats: string, host: string, path: string): FieldReport | null {
  const l = text(label.replace(/[\s*✱]+$/, ''), 200);
  if (!l || looksPersonal(l)) return null;
  const opts = options.map((o) => text(o, 80)).filter(Boolean).slice(0, 30);
  return {
    ats, host, path, label: l, canonical, reason,
    field: {
      type: text(el.getAttribute('type'), 24), tag: el.tagName.toLowerCase(), role: text(el.getAttribute('role'), 24),
      autocomplete: text(el.getAttribute('autocomplete'), 40), name: text(el.getAttribute('name'), 80), id: text(el.getAttribute('id'), 80),
      required, ...(opts.length ? { options: opts } : {}),
    },
  };
}

/**
 * The required questions still empty after autofill, each with the reason it was left:
 * needs_user (consent, EEO, "tell us about a relative": by design), no_profile_value (a rule knows the question and the
 * profile has no answer), widget_unsupported (a value existed but no control took it), upload_blocked (a resume was
 * available and did not attach), needs_ai (free text), no_match (no rule knows the question).
 */
export function buildFieldReports(doc: Document, url: string, ats: string, profile: CandidateProfile, ctx: FillContext, opts: { resumeProvided: boolean }): FieldReport[] {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return []; }
  const path = cleanPath(url);
  const out: FieldReport[] = [];
  const add = (r: FieldReport | null) => { if (r) out.push(r); };

  for (const q of collectQuestions(doc) as Question[]) {
    if (!q.required || !q.label || q.el.closest('[aria-disabled="true"]') || (q.el as HTMLInputElement).readOnly || !isEmptyQuestion(q)) continue;
    const key = canonicalKey(q.label);
    let reason: ReportReason;
    if (key === 'consent' || key === 'user' || isEeoKey(key) || isConsentOptions(q.options)) reason = 'needs_user';
    else if (key) reason = answerFor(q, key, profile, ctx) ? 'widget_unsupported' : 'no_profile_value';
    else reason = q.kind === 'textarea' ? 'needs_ai' : 'no_match';
    add(describe(q.el, q.label, true, q.options, key ?? '', reason, ats, host, path));
  }

  for (const input of deepQueryAll<HTMLInputElement>(doc, 'input[type="file"]')) {
    if (input.disabled || (input.files && input.files.length > 0)) continue;
    const group = input.closest('[aria-required], [aria-labelledby]');
    const labelledBy = group?.getAttribute('aria-labelledby');
    // The group's own heading first: Greenhouse's <label for> on the hidden input just says "Attach".
    const label = (labelledBy ? doc.getElementById(labelledBy)?.textContent ?? '' : '').trim() || detectQuestionText(input) || 'File upload';
    const required = input.required || group?.getAttribute('aria-required') === 'true' || !!input.closest('[aria-required="true"]');
    if (!required) continue;
    const isResume = /resume|résumé|\bcv\b|curriculum/i.test(`${label} ${input.name} ${input.id}`);
    add(describe(input, label, true, [], isResume ? 'resume' : '', isResume ? (opts.resumeProvided ? 'upload_blocked' : 'no_profile_value') : 'no_match', ats, host, path));
  }
  return out.slice(0, 50);
}
