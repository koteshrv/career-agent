import type { CandidateProfile } from '../../types';
import { setNativeSelect, checkMatchingRadio, setNativeValue } from './helpers';
import { detectQuestionText } from './questions';
import { markFilled } from './report';

/**
 * Answers that come straight from the profile and are shared by every ATS: work authorization, sponsorship, and the
 * fields Indian forms ask for (CTC, expected CTC, notice period, total experience, current company).
 */

const AUTHORIZED = new Set(['US_CITIZEN', 'GREEN_CARD', 'PERMANENT_RESIDENT']);
const AUTH_Q = /authori[sz]ed to work|legal(ly)?\b.*\bauthori[sz]|right to work|eligible to work/i;
const SPONSOR_Q = /sponsor/i;

export type WorkAuthAnswer = { field: 'Work Authorized' | 'Requires Sponsorship'; yes: boolean };

/**
 * Yes/No for a work-authorization or sponsorship question, or null to leave it to the user. Nothing is answered until
 * the profile's work authorization is set, and the two questions stay separate: needing sponsorship never answers
 * "authorized to work: No".
 */
export function workAuthAnswer(label: string, p: CandidateProfile): WorkAuthAnswer | null {
  if (!p.workAuthorization) return null;
  const sponsorship = p.requiresSponsorship || p.workAuthorization === 'NEED_SPONSORSHIP';
  const authorized = AUTHORIZED.has(p.workAuthorization);
  if (AUTH_Q.test(label)) {
    // "Authorized to work ... without sponsorship?" asks both at once.
    if (SPONSOR_Q.test(label)) return sponsorship ? { field: 'Work Authorized', yes: false } : authorized ? { field: 'Work Authorized', yes: true } : null;
    return authorized ? { field: 'Work Authorized', yes: true } : null;
  }
  if (SPONSOR_Q.test(label)) return { field: 'Requires Sponsorship', yes: sponsorship };
  return null;
}

/** Picks Yes or No in a native select or radio group inside `field`. */
export function chooseYesNo(field: Element, yes: boolean): boolean {
  const re = yes ? /^\s*yes\b/i : /^\s*no\b/i;
  const select = field.querySelector<HTMLSelectElement>('select');
  if (select && setNativeSelect(select, (t, v) => re.test(t) || re.test(v))) return true;
  return checkMatchingRadio(field, re);
}

/** Work-auth / sponsorship for one ATS question block; returns the detail to report, if any. */
export function fillWorkAuth(field: Element, label: string, p: CandidateProfile): WorkAuthAnswer | null {
  const a = workAuthAnswer(label, p);
  return a && chooseYesNo(field, a.yes) ? a : null;
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace(/,/g, '').trim());
  return String(s ?? '').trim() && Number.isFinite(n) ? n : null;
};
const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The value for an India-style profile question, shaped to what the field asks for (lakhs, rupees, days or months),
 * or null when the label is something else or the profile has no value.
 */
export function profileFieldValue(label: string, p: CandidateProfile, numeric = false): { field: string; value: string } | null {
  const l = label.toLowerCase();
  const money = (lpa: number | null, field: string) => {
    if (lpa === null) return null;
    if (/lpa|lakh|lac\b|lacs/.test(l)) return { field, value: fmt(lpa) };
    if (/\binr\b|₹|rupees|in rs\b|per annum|annual|p\.a\./.test(l)) return { field, value: String(Math.round(lpa * 100_000)) };
    return { field, value: numeric ? fmt(lpa) : `${fmt(lpa)} LPA` };
  };
  if (/expected (ctc|salary|compensation|pay)|salary expectation|desired (salary|ctc|compensation)|expected annual/.test(l)) return money(num(p.expectedCtcLpa), 'Expected CTC');
  if (/current (ctc|salary|compensation|annual (ctc|salary|compensation)|fixed)|present (ctc|salary)|\bctc\b|current package/.test(l)) return money(num(p.currentCtcLpa), 'Current CTC');
  if (/notice period|notice \(?in|how soon can you join|joining time/.test(l)) {
    const days = num(p.noticeDays);
    if (days === null) return null;
    if (/month/.test(l)) return { field: 'Notice period', value: fmt(days / 30) };
    return { field: 'Notice period', value: numeric || /days/.test(l) ? fmt(days) : `${fmt(days)} days` };
  }
  // Total experience only; "years of experience with Python" is a skill question.
  const exp = l.replace(/\(?in (years|yrs)\)?/g, '');
  if (/\b(total|overall)\b.*\bexperience\b|years of (professional |work |industry |relevant )?experience|^\s*(work |total )?experience\b|\byoe\b/.test(exp) && !/\bexperience (with|in|using|on)\b|\b(with|using)\b/.test(exp)) {
    const yoe = num(p.totalYoe);
    return yoe === null ? null : { field: 'Total experience', value: fmt(yoe) };
  }
  if (/current (company|employer|organi[sz]ation)|present (company|employer|organi[sz]ation)|currently (working|employed) (at|with)|current workplace/.test(l)) {
    return p.currentCompany?.trim() ? { field: 'Current company', value: p.currentCompany.trim() } : null;
  }
  return null;
}

/** Fills empty text/number inputs whose question matches a profile field above. Returns what it set. */
export function fillProfileFields(doc: Document, p: CandidateProfile): Record<string, string> {
  const out: Record<string, string> = {};
  const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="number"], input:not([type])'));
  for (const input of inputs) {
    if (input.disabled || input.readOnly || input.value.trim() || input.getAttribute('role') === 'combobox') continue;
    const label = detectQuestionText(input);
    const hit = label && profileFieldValue(label, p, input.type === 'number');
    if (!hit) continue;
    setNativeValue(input, hit.value);
    out[hit.field] = hit.value;
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** react-select and similar comboboxes (Greenhouse's new job boards): type, then click the option that matches. */
export async function pickComboboxOption(input: HTMLInputElement, typed: string, match: RegExp, waitMs = 300): Promise<string | null> {
  const doc = input.ownerDocument;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return null;
  input.focus();
  // Greenhouse opens its menu on a click, not on typing alone; then the typed text filters the options.
  if (input.getAttribute('aria-expanded') !== 'true') {
    for (const type of ['mousedown', 'mouseup', 'click']) input.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  }
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set?.call(input, typed);
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  await sleep(waitMs);
  const listId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
  const scope: ParentNode = (listId && doc.getElementById(listId)) || input.closest('[class*="container"], .select-shell') || doc;
  const option = Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => match.test((o.textContent || '').trim()));
  if (!option) {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set?.call(input, '');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.blur();
    return null;
  }
  const text = (option.textContent || '').trim();
  option.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }));
  option.click();
  markFilled(input);
  return text;
}

/** The value a combobox shows once picked (react-select renders it beside the input). */
export function comboboxValue(input: Element): string {
  return input.closest('[class*="control"]')?.querySelector('[class*="singleValue"], [class*="multiValue"]')?.textContent?.trim() || '';
}

/** Yes/No comboboxes for work authorization and sponsorship, and Country from the profile location. */
export async function fillComboboxes(doc: Document, p: CandidateProfile): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const country = p.location.split(',').pop()?.trim() || '';
  for (const input of Array.from(doc.querySelectorAll<HTMLInputElement>('input[role="combobox"]'))) {
    if (input.disabled || comboboxValue(input) || input.type === 'search') continue;
    const label = detectQuestionText(input);
    const wa = label ? workAuthAnswer(label, p) : null;
    if (wa) {
      const picked = await pickComboboxOption(input, wa.yes ? 'Yes' : 'No', wa.yes ? /^yes\b/i : /^no\b/i);
      if (picked) out[wa.field] = picked;
    } else if (/^country\b/i.test(label) && country) {
      const picked = await pickComboboxOption(input, country, new RegExp(`^${country.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
      if (picked) out['Country'] = picked;
    }
  }
  return out;
}
