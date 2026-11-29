import type { FillReport } from '../../types';
import { detectQuestionText } from './questions';
import { DROPDOWN, dropdownValue } from './fields';

/**
 * What autofill did, made visible: every field it set is marked and outlined, every required field still empty is
 * outlined in amber, and the popup or in-page panel gets the lists. The marks are plain attributes and one stylesheet,
 * removed on the next run.
 */
const ATTR = 'data-careeragent-filled';
const STYLE_ID = 'careeragent-autofill-style';
const AI_ATTR = 'data-careeragent-ai';
const AI_TIP = 'Mapped by AI, check';

function ensureStyle(doc: Document) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    [${ATTR}] { outline: 2px solid rgba(34, 197, 94, 0.75) !important; outline-offset: 2px !important; transition: outline-color .6s; }
    [data-careeragent-attention] { outline: 2px solid rgba(245, 158, 11, 0.85) !important; outline-offset: 2px !important; }
    [${ATTR}][${AI_ATTR}] { outline: 2px dashed rgba(139, 92, 246, 0.9) !important; }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

export function markFilled(el: Element) {
  try {
    ensureStyle(el.ownerDocument);
    el.setAttribute(ATTR, '1');
  } catch {}
}

/** A field filled through the AI label mapping: dashed violet outline and a "check this" tooltip. */
export function markAIMapped(el: Element) {
  markFilled(el);
  try {
    el.setAttribute(AI_ATTR, '1');
    if (!el.getAttribute('title')) el.setAttribute('title', AI_TIP);
  } catch {}
}

export function clearMarks(doc: Document) {
  for (const el of Array.from(doc.querySelectorAll(`[${ATTR}], [data-careeragent-attention]`))) {
    el.removeAttribute(ATTR);
    el.removeAttribute('data-careeragent-attention');
    if (el.hasAttribute(AI_ATTR)) {
      el.removeAttribute(AI_ATTR);
      if (el.getAttribute('title') === AI_TIP) el.removeAttribute('title');
    }
  }
}

/** The upload block's own label (Greenhouse: role=group aria-labelledby="upload-label-resume" → "Resume/CV*"). */
function groupLabel(el: Element): string {
  const ids = el.closest('[role="group"][aria-labelledby]')?.getAttribute('aria-labelledby') || '';
  return ids.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
}

const isFile = (el: Element) => el instanceof HTMLInputElement && el.type === 'file';

/** react-select keeps the picked value beside its (always empty) input. */
const comboValue = (el: Element) => el.closest('[class*="control"]')?.querySelector('[class*="singleValue"], [class*="single-value"], [class*="multiValue"]')?.textContent?.trim() || '';

function labelFor(el: Element): string {
  if (isFile(el) && groupLabel(el)) return groupLabel(el).slice(0, 80);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.matches(DROPDOWN)) {
    const q = detectQuestionText(el as HTMLInputElement);
    if (q) return q;
  }
  const id = el.getAttribute('id');
  const doc = el.ownerDocument;
  const byFor = id ? doc.querySelector(`label[for="${CSS_escape(id)}"]`) : null;
  const text = (byFor?.textContent || el.closest('label')?.textContent || el.getAttribute('aria-label') || el.getAttribute('name') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 80) || (el instanceof HTMLInputElement && el.type === 'file' ? 'File upload' : el.tagName.toLowerCase());
}

/** A radio or checkbox: its own option label (wrapping or for=), else aria-label, else its value. */
function choiceText(el: HTMLInputElement): string {
  if (el.type === 'checkbox' && !el.checked) return 'unchecked';
  const text = (el.labels?.[0]?.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  return text || (el.value && el.value !== 'on' ? el.value : 'selected');
}

function CSS_escape(s: string): string {
  return s.replace(/["\\]/g, '\\$&');
}

function isVisible(el: Element): boolean {
  const he = el as HTMLElement;
  if (he.hidden || he.getAttribute('aria-hidden') === 'true') return false;
  const view = el.ownerDocument.defaultView;
  if (!view) return true;
  const cs = view.getComputedStyle(he);
  return cs.display !== 'none' && cs.visibility !== 'hidden';
}

function isEmpty(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio') {
      const name = el.name;
      const group = name ? Array.from(el.ownerDocument.querySelectorAll<HTMLInputElement>(`input[type="${el.type}"][name="${CSS_escape(name)}"]`)) : [el];
      return !group.some((g) => g.checked);
    }
    if (el.type === 'file') return !el.files || el.files.length === 0;
    if (el.getAttribute('role') === 'combobox') return !comboValue(el);
    return el.value.trim() === '';
  }
  if (el instanceof HTMLTextAreaElement) return el.value.trim() === '';
  if (el instanceof HTMLSelectElement) return el.value === '' || el.selectedIndex < 0;
  if (el.matches(DROPDOWN)) return !dropdownValue(el);
  return false;
}

export function buildFillReport(doc: Document): FillReport {
  const filled: FillReport['filled'] = [];
  for (const el of Array.from(doc.querySelectorAll(`[${ATTR}]`))) {
    // What the user sees, not the submitted value: Greenhouse Yes/No selects submit "1"/"0".
    const value = isFile(el) ? (el as HTMLInputElement).files?.[0]?.name || 'file'
      : el.getAttribute('role') === 'combobox' ? comboValue(el)
      : el instanceof HTMLSelectElement ? Array.from(el.selectedOptions, (o) => o.textContent?.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ')
      : el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') ? choiceText(el)
      : el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value
      : (el.textContent || '').replace(/\s+/g, ' ').trim(); // Yes/No button rows
    filled.push({ label: labelFor(el), value: String(value).slice(0, 120) });
  }
  const seen = new Set<string>();
  const empty: string[] = [];
  const candidates = Array.from(doc.querySelectorAll<Element>(`input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, ${DROPDOWN}`));
  for (const el of candidates) {
    // A file input is often hidden behind an "Attach" button, with "required" on its upload group instead.
    const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true' || (isFile(el) && !!el.closest('[aria-required="true"]'));
    if (!required || (el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly || el.closest('[aria-disabled="true"]') || !isVisible(el) || !isEmpty(el) || el.hasAttribute(ATTR)) continue;
    const label = labelFor(el);
    const key = `${(el as HTMLInputElement).name || ''}|${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    empty.push(label);
    try { el.setAttribute('data-careeragent-attention', '1'); } catch {}
  }
  return { filled, empty };
}
