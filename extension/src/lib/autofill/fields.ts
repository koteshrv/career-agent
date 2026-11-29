import { detectQuestionText } from './questions';
import { setNativeValue } from './helpers';
import { markFilled } from './report';
import { canonicalKey } from './canonical';

/**
 * One form question, whatever control it uses: text, textarea, native select, radio group, checkbox group,
 * react-select style combobox, or a row of Yes/No buttons (Ashby). Lets every answer source (profile, answer bank,
 * AI mapping) fill and read back every control type the same way.
 */
export type Kind = 'text' | 'number' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'combobox' | 'buttons' | 'dropdown';

export interface Question {
  label: string;
  kind: Kind;
  /** The control to mark and to read (first radio/checkbox/button of a group). */
  el: HTMLElement;
  /** Radios, checkboxes or buttons of a group; the control itself otherwise. */
  controls: HTMLElement[];
  options: string[];
  required: boolean;
}

/** What to put in a question. `text` always; `yes`/`num` let choice controls pick by meaning. */
export interface Answer {
  text: string;
  yes?: boolean;
  num?: number;
  /** Other spellings of `text` (country names, city aliases). */
  alts?: string[];
  /** Only an option equal to `text` (EEO). "Decline" variants count as equal. */
  exact?: boolean;
  /** Pick the first option that starts with `text` (location typeaheads). */
  prefix?: boolean;
}

/**
 * querySelectorAll that also looks inside open shadow roots (SmartRecruiters renders every input in web components).
 * Light DOM matches first, then each shadow tree's, in host order.
 */
export function deepQueryAll<T extends Element = HTMLElement>(root: Document | ShadowRoot | Element, selector: string): T[] {
  const out = Array.from(root.querySelectorAll<T>(selector));
  for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) out.push(...deepQueryAll<T>(el.shadowRoot, selector));
  return out;
}

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'password', 'search']);
const PLACEHOLDER_OPTION = /^(select|choose|pick|please select|--|—|-)\b|^\s*$|^select\.\.\.$/i;
const optText = (s: string | null | undefined) => (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const isYesNo = (t: string) => /^(yes|no)$/i.test(t.trim());

/** react-select keeps the picked value beside its (always empty) input. */
export function comboboxValue(input: Element): string {
  return optText(input.closest('[class*="control"]')?.querySelector('[class*="singleValue"], [class*="single-value"], [class*="multiValue"]')?.textContent) ||
    (input as HTMLInputElement).value?.trim() || '';
}

function labelOfChoice(input: HTMLInputElement): string {
  const doc = input.getRootNode() as Document | ShadowRoot;
  const l = input.closest('label') || (input.id ? doc.querySelector(`label[for="${cssEscape(input.id)}"]`) : null);
  return optText(l?.textContent) || optText(input.getAttribute('aria-label')) || optText(input.value);
}

const cssEscape = (s: string) => s.replace(/["\\]/g, '\\$&');

/** The question a group of choices answers: legend, aria label, or the nearest label-like text above the group. */
export function groupQuestionText(controls: HTMLElement[]): string {
  const first = controls[0];
  const doc = first.ownerDocument;
  const group = first.closest('fieldset, [role="radiogroup"], [role="group"]');
  if (group) {
    const legend = group.querySelector('legend');
    if (legend && optText(legend.textContent)) return optText(legend.textContent);
    const by = group.getAttribute('aria-labelledby');
    const t = by ? optText(by.split(/\s+/).map((id) => doc.getElementById(id)?.textContent || '').join(' ')) : '';
    if (t) return t;
    if (group.getAttribute('aria-label')) return optText(group.getAttribute('aria-label'));
  }
  const own = new Set<Element>(controls);
  const isOptionLabel = (el: Element) =>
    controls.some((c) => el.contains(c) || (el.tagName === 'LABEL' && (el as HTMLLabelElement).htmlFor && (el as HTMLLabelElement).htmlFor === c.id));
  let node: Element | null = first.parentElement;
  for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
    const cands = Array.from(node.querySelectorAll('label, legend, h1, h2, h3, h4, h5, h6, p, span, strong, div'));
    for (const el of cands) {
      if (own.has(el) || isOptionLabel(el) || el.querySelector('input, select, textarea, button')) continue;
      // Only text before the first choice is the question; text after it is help or another field.
      if (!(el.compareDocumentPosition(first) & 4 /* FOLLOWING */)) continue;
      const t = optText(el.textContent);
      if (t.length > 2 && t.length < 400 && !/^(required|optional|\*)$/i.test(t)) return t;
    }
  }
  return '';
}

/** "Expected Salary" next to a read-only "INR" box or an INR currency picker (Keka) asks for rupees: say so in the label. */
function withCurrency(input: HTMLInputElement, label: string): string {
  if (!label || /\b(inr|usd|eur|lpa|lakhs?|rupees)\b|₹|\$/i.test(label)) return label;
  // Only the input's own group: a box holding just this input and its currency.
  let box: Element | null = input.parentElement;
  for (let i = 0; box && i < 3; i++, box = box.parentElement) {
    const inputs = box.querySelectorAll('input');
    const selects = box.querySelectorAll('select');
    if (inputs.length + selects.length > 2) break;
    const cur = Array.from(inputs).find((r) => r !== input && r.readOnly && /^(INR|USD|EUR|GBP|SGD|AED|₹|\$)$/.test(r.value.trim()))?.value.trim() ||
      // A currency picker beside the amount: rupees when it offers INR and nothing else is picked yet.
      (selects[0] && (!selects[0].value || selects[0].value === 'INR') && Array.from(selects[0].options).some((o) => o.value === 'INR') ? 'INR' : '');
    if (cur) return `${label} (${cur})`;
  }
  return label;
}

const visible = (el: HTMLElement) => !el.hidden && el.getAttribute('aria-hidden') !== 'true';

/** Every answerable question on the page, in document order. File inputs are left to the resume step. */
export function collectQuestions(doc: Document): Question[] {
  const out: Question[] = [];
  const grouped = new Set<Element>();
  // Yes/No button rows (Ashby Boolean questions), and any hidden checkbox they drive.
  for (const row of deepQueryAll<HTMLElement>(doc, 'div, span, fieldset')) {
    const buttons = Array.from(row.children).filter((c): c is HTMLButtonElement => c.tagName === 'BUTTON');
    if (buttons.length !== 2 || !buttons.every((b) => isYesNo(optText(b.textContent)))) continue;
    const entry = row.closest('[class*="fieldEntry"], .ashby-application-form-field-entry, .field, [class*="field"]') || row.parentElement;
    entry?.querySelectorAll('input[type="checkbox"]').forEach((c) => grouped.add(c));
    out.push({ label: groupQuestionText(buttons), kind: 'buttons', el: buttons[0], controls: buttons, options: buttons.map((b) => optText(b.textContent)), required: !!entry?.querySelector('[required], [aria-required="true"], [class*="required"]') });
  }
  for (const el of deepQueryAll<HTMLElement>(doc, 'input, textarea, select')) {
    if (grouped.has(el)) continue;
    const input = el as HTMLInputElement;
    if (input.disabled || (el.tagName === 'INPUT' && SKIP_TYPES.has(input.type))) continue;
    // react-select's shadow input that only carries "required".
    if (el.getAttribute('aria-hidden') === 'true' && el.getAttribute('tabindex') === '-1') continue;
    const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
    if (input.type === 'radio' || input.type === 'checkbox') {
      const group = input.name
        ? Array.from((input.getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLInputElement>(`input[type="${input.type}"][name="${cssEscape(input.name)}"]`))
        : [input];
      group.forEach((g) => grouped.add(g));
      const options = group.map(labelOfChoice);
      // A lone checkbox is its own question ("I agree to …"); a group asks the question above it.
      const own = group.length === 1 && input.type === 'checkbox';
      // "Current role" beside an employment's dates is its own question, not part of the heading above it.
      const label = own ? (canonicalKey(options[0]) === 'jobCurrent' ? options[0] : groupQuestionText(group) || options[0]) : groupQuestionText(group);
      out.push({ label, kind: input.type as Kind, el: group[0], controls: group, options, required: required || group.some((g) => g.required) });
      continue;
    }
    if (el.tagName === 'SELECT') {
      const s = el as HTMLSelectElement;
      out.push({ label: detectQuestionText(s as unknown as HTMLInputElement), kind: 'select', el, controls: [el], options: Array.from(s.options).map((o) => optText(o.text)), required });
      continue;
    }
    if (input.readOnly || (!visible(el) && !el.closest('[class*="select"]'))) continue;
    const kind: Kind = el.tagName === 'TEXTAREA' ? 'textarea' : input.getAttribute('role') === 'combobox' ? 'combobox' : input.type === 'number' ? 'number' : 'text';
    out.push({ label: withCurrency(input, detectQuestionText(input)), kind, el, controls: [el], options: [], required });
  }
  // Button / div dropdowns that open a listbox: Workday's "Select One", Angular Material's <mat-select>, Phenom/Oracle
  // custom selects. Their options only exist while open, so the question has none until it is filled.
  for (const el of deepQueryAll<HTMLElement>(doc, DROPDOWN)) {
    if (el.tagName === 'INPUT' || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || !visible(el)) continue;
    const label = detectQuestionText(el as unknown as HTMLInputElement);
    if (!label) continue;
    out.push({ label, kind: 'dropdown', el, controls: [el], options: [], required: el.getAttribute('aria-required') === 'true' || el.hasAttribute('required') });
  }
  return out;
}

/** A control that opens a listbox on click and shows its choice as text (not an input). */
export const DROPDOWN = 'button[aria-haspopup="listbox"], mat-select, [role="combobox"][aria-haspopup="listbox"]:not(input), [role="button"][aria-haspopup="listbox"]';

/** The text a dropdown shows for its choice, '' while it shows a placeholder ("Select One"). */
export function dropdownValue(el: Element): string {
  const own = el.querySelector('.mat-select-value-text, [class*="singleValue"], [class*="single-value"], [class*="selected-value"]');
  if (own?.textContent?.trim()) return optText(own.textContent);
  if (el.querySelector('[class*="placeholder"]')) return '';
  const t = optText(el.textContent);
  return PLACEHOLDER_OPTION.test(t) ? '' : t;
}

const pressed = (b: Element) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true' || b.getAttribute('data-state') === 'on' || /(^|[\s_-])(active|selected|checked|isSelected)/i.test(b.className);

/** The question's current answer as text ('' when empty). Multi-choice answers are joined with " | ". */
export function readValue(q: Question): string {
  switch (q.kind) {
    case 'select': {
      const s = q.el as HTMLSelectElement;
      const o = s.options[s.selectedIndex];
      return o && o.value !== '' && !PLACEHOLDER_OPTION.test(optText(o.text)) ? optText(o.text) : '';
    }
    case 'radio':
    case 'checkbox':
      return (q.controls as HTMLInputElement[]).map((c, i) => (c.checked ? q.options[i] : '')).filter(Boolean).join(' | ');
    case 'buttons': {
      const i = q.controls.findIndex(pressed);
      return i >= 0 ? q.options[i] : '';
    }
    case 'combobox':
      return comboboxValue(q.el);
    case 'dropdown':
      return dropdownValue(q.el);
    default:
      return (q.el as HTMLInputElement).value.trim();
  }
}

export const isEmptyQuestion = (q: Question) => readValue(q) === '';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]+/g, ' ').trim();
const DECLINE = /decline|prefer not|don'?t wish|do not wish|not wish to|not to (say|disclose|answer|self)|rather not|choose not|not specified/i;

/** [lo, hi] a range option covers ("31-60 Days", "4+ Years", "10 to 20 L", "Under 10L"), or null. */
export function parseRange(option: string): [number, number] | null {
  const s = option.toLowerCase().replace(/,/g, '');
  if (/\bimmediate|\bfresher\b|^none$|no experience|^nil$/.test(s)) return [0, 0];
  let m = s.match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)/);
  if (m) return [+m[1], +m[2]];
  m = s.match(/(?:under|less than|below|up ?to|upto|<)\s*(\d+(?:\.\d+)?)/);
  if (m) return [0, +m[1] - 1e-9];
  m = s.match(/(?:above|more than|over|greater than|>)\s*(\d+(?:\.\d+)?)/);
  if (m) return [+m[1] + 1e-9, Infinity];
  m = s.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (m) return [+m[1], Infinity];
  m = s.match(/^\s*(\d+(?:\.\d+)?)\s*(years?|yrs?|days?|months?|l|lpa|lakhs?|lacs?)?\s*$/);
  if (m) return [+m[1], +m[1]];
  return null;
}

/** Index of the option an answer picks, or -1. Picks only when exactly one option fits (or the closest range). */
export function pickOption(options: string[], a: Answer): number {
  const n = options.map((o) => norm(o));
  const real = (i: number) => !PLACEHOLDER_OPTION.test(options[i]);
  const unique = (pred: (o: string, i: number) => boolean) => {
    const hits = n.map((o, i) => (real(i) && pred(o, i) ? i : -1)).filter((i) => i >= 0);
    return hits.length === 1 ? hits[0] : -1;
  };
  if (a.exact) {
    const i = n.indexOf(norm(a.text));
    if (i >= 0) return i;
    return DECLINE.test(a.text) ? unique((_o, j) => DECLINE.test(options[j])) : -1;
  }
  if (a.yes !== undefined) {
    const re = a.yes ? /^yes\b/ : /^no\b/;
    const i = unique((o) => re.test(o));
    if (i >= 0) return i;
  }
  if (a.num !== undefined) {
    let ranges = options.map((o, i) => (real(i) ? parseRange(o) : null));
    if (ranges.some(Boolean)) {
      // Rupee ranges against a value in lakhs; month ranges against days.
      let v = a.num;
      const nums = ranges.filter((r): r is [number, number] => !!r).flatMap((r) => r.filter(Number.isFinite));
      if (nums.length && Math.max(...nums) >= 1000 && v < 1000) v *= 100_000;
      let best = -1;
      // 4.5 years against "2-4 years" / "5-8 years": the whole years completed.
      const covers = (r: [number, number] | null, x: number) => !!r && x >= r[0] && x <= r[1];
      if (!ranges.some((r) => covers(r, v)) && !Number.isInteger(v)) v = Math.floor(v);
      ranges.forEach((r, i) => {
        if (!r || v < r[0] || v > r[1]) return;
        const b = best >= 0 ? ranges[best]! : null;
        if (!b || r[0] > b[0] || (r[0] === b[0] && r[1] - r[0] < b[1] - b[0])) best = i;
      });
      if (best >= 0) return best;
      ranges = [];
    }
  }
  for (const t of [a.text, ...(a.alts || [])].map(norm).filter(Boolean)) {
    const eq = unique((o) => o === t);
    if (eq >= 0) return eq;
    if (a.prefix) {
      // "Bengaluru, Karnataka, India" before "Bengaluru Rural, …": the city itself first, then anything starting with it.
      const own = options.findIndex((o, j) => real(j) && norm(o.split(',')[0]) === t);
      if (own >= 0) return own;
      const i = n.findIndex((o, j) => real(j) && o.startsWith(t));
      if (i >= 0) return i;
      continue;
    }
    const sw = unique((o) => o.startsWith(t + ' ') || t.startsWith(o + ' '));
    if (sw >= 0) return sw;
    const has = unique((o) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(o));
    if (has >= 0) return has;
  }
  return -1;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The options a combobox lists, read by opening its menu (react-select keeps them out of the DOM until then); closed again after. */
export async function comboboxOptions(input: HTMLInputElement, waitMs = 300): Promise<string[]> {
  const doc = input.ownerDocument;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return [];
  input.focus();
  if (input.getAttribute('aria-expanded') !== 'true') {
    for (const type of ['mousedown', 'mouseup', 'click']) input.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  }
  let opts: string[] = [];
  for (let t = 0; t < 3 && !opts.length; t++) {
    await sleep(waitMs);
    const listId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
    const root = input.getRootNode() as Document | ShadowRoot;
    const scope: ParentNode | null = (listId && (root.getElementById(listId) || doc.getElementById(listId))) || input.closest('.select-shell, [class*="fieldEntry"], .field-wrapper, [role="group"]');
    opts = scope ? Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')).map((o) => optText(o.textContent)).filter(Boolean) : [];
  }
  input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  input.blur();
  // Some widgets ignore Escape and blur and stay open over the form: click outside, then toggle it shut.
  await sleep(60);
  if (input.getAttribute('aria-expanded') === 'true') {
    doc.body.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await sleep(60);
    if (input.getAttribute('aria-expanded') === 'true') for (const type of ['mousedown', 'mouseup', 'click']) input.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  }
  return opts;
}

/** react-select and similar comboboxes: open, type, then click the option the answer picks. */
export async function pickCombobox(input: HTMLInputElement, typed: string, a: Answer, waitMs = 300): Promise<string | null> {
  const doc = input.ownerDocument;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return null;
  const setValue = (v: string) => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set?.call(input, v);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  input.focus();
  // Greenhouse opens its menu on a click, not on typing alone; then the typed text filters the options.
  if (input.getAttribute('aria-expanded') !== 'true') {
    for (const type of ['mousedown', 'mouseup', 'click']) input.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  }
  let opts: HTMLElement[] = [];
  // Typing the answer first; when nothing matches and the answer has other spellings ("B.Tech" → "Bachelor's Degree"),
  // an empty search lists every option for them to be matched against.
  for (const attempt of a.alts?.length && typed ? [typed, ''] : [typed]) {
    setValue(attempt);
    // Location typeaheads answer from a server; give them a few more ticks.
    for (let t = 0; t < (a.prefix ? 4 : 3) && !opts.length; t++) {
      await sleep(t ? waitMs * 2 : waitMs);
      const listId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
      // Only this input's own listbox: pages keep other option lists in the DOM (Greenhouse's 245 phone countries).
      const root = input.getRootNode() as Document | ShadowRoot;
      const scope: ParentNode | null = (listId && (root.getElementById(listId) || doc.getElementById(listId))) || input.closest('.select-shell, [class*="fieldEntry"], .field-wrapper, [role="group"]');
      opts = scope ? Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')) : [];
    }
    if (opts.length) break;
  }
  const i = pickOption(opts.map((o) => optText(o.textContent)), a);
  if (i < 0) {
    setValue('');
    input.blur();
    return null;
  }
  const option = opts[i];
  const text = optText(option.textContent);
  option.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }));
  option.click();
  markFilled(input);
  return text;
}

/** Opens a button/div dropdown, waits for its listbox, clicks the option the answer picks. Null (and closed again) when none fits. */
export async function pickDropdown(el: HTMLElement, a: Answer, waitMs = 250): Promise<string | null> {
  const doc = el.ownerDocument;
  const root = el.getRootNode() as Document | ShadowRoot;
  const before = new Set(doc.querySelectorAll('[role="listbox"]'));
  click(el);
  let opts: HTMLElement[] = [];
  for (let t = 0; t < 4 && !opts.length; t++) {
    await sleep(waitMs);
    const id = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
    const own = id ? root.getElementById?.(id) ?? doc.getElementById(id) : null;
    // Its own listbox, else one that appeared with the click (Material renders it in an overlay at the end of <body>).
    const lists = own ? [own] : Array.from(doc.querySelectorAll<HTMLElement>('[role="listbox"]')).filter((l) => !before.has(l));
    opts = lists.flatMap((l) => Array.from(l.querySelectorAll<HTMLElement>('[role="option"]')));
  }
  const i = pickOption(opts.map((o) => optText(o.textContent)), a);
  if (i < 0) {
    el.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (opts.length) click(el);
    return null;
  }
  const text = optText(opts[i].textContent);
  click(opts[i]);
  markFilled(el);
  return text;
}

function click(el: HTMLElement) {
  const win = el.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  if (win) for (const type of ['mousedown', 'mouseup']) el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  el.click();
}

/** Puts an answer into a question. Returns the text it set, or null when nothing fits (a Promise for comboboxes). */
export function applyAnswer(q: Question, a: Answer): string | null | Promise<string | null> {
  switch (q.kind) {
    case 'text':
    case 'textarea':
    case 'number': {
      const v = q.kind === 'number' && a.num !== undefined ? String(a.num) : a.text;
      if (!v || (q.kind === 'number' && !/^-?\d+(\.\d+)?$/.test(v))) return null;
      setNativeValue(q.el as HTMLInputElement, v);
      return v;
    }
    case 'select': {
      const s = q.el as HTMLSelectElement;
      const i = pickOption(q.options, a);
      if (i < 0) return null;
      s.selectedIndex = i;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(s), 'value')?.set?.call(s, s.options[i].value);
      for (const t of ['input', 'change']) s.dispatchEvent(new (s.ownerDocument.defaultView as Window & typeof globalThis).Event(t, { bubbles: true }));
      markFilled(s);
      return q.options[i];
    }
    case 'radio':
    case 'checkbox': {
      // A checkbox group takes every saved choice ("A | B"); a radio group one.
      const wanted = q.kind === 'checkbox' && a.text.includes(' | ') ? a.text.split(' | ').map((t) => ({ ...a, text: t })) : [a];
      const picked = wanted.map((w) => pickOption(q.options, w)).filter((i) => i >= 0);
      if (!picked.length) return null;
      for (const i of picked) {
        const c = q.controls[i] as HTMLInputElement;
        if (!c.checked) click(c);
        if (!c.checked) c.checked = true;
        markFilled(c);
      }
      return picked.map((i) => q.options[i]).join(' | ');
    }
    case 'buttons': {
      const i = pickOption(q.options, a);
      if (i < 0) return null;
      click(q.controls[i]);
      markFilled(q.controls[i]);
      return q.options[i];
    }
    case 'dropdown':
      return pickDropdown(q.el, a);
    case 'combobox': {
      const typed = a.exact || q.options.length ? '' : a.yes !== undefined && a.num === undefined ? (a.yes ? 'Yes' : 'No') : a.num !== undefined ? '' : a.text;
      return pickCombobox(q.el as HTMLInputElement, typed, a);
    }
  }
}
