import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/** Loads tests/fixtures/<name> in jsdom at `url`, with the stand-ins a real Chrome page has (DataTransfer, files) and react-select behaviour for every `.select-shell[data-options]`. */
export function loadForm(name: string, url: string) {
  const d = new JSDOM(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'), { url, pretendToBeVisual: true });
  const w = d.window as unknown as Record<string, unknown> & Window;
  for (const k of ['HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLElement', 'HTMLButtonElement']) (globalThis as Record<string, unknown>)[k] = w[k];
  const store = new WeakMap();
  (w as unknown as Record<string, unknown>).DataTransfer = class { files: unknown[] = []; items = { add: (f: unknown) => this.files.push(f) }; };
  Object.defineProperty((w as unknown as { HTMLInputElement: { prototype: object } }).HTMLInputElement.prototype, 'files', { configurable: true, get() { return store.get(this) || []; }, set(v) { store.set(this, v); } });
  const doc = d.window.document;
  for (const shell of Array.from(doc.querySelectorAll<HTMLElement>('.select-shell[data-options]'))) reactSelect(doc, shell);
  for (const b of Array.from(doc.querySelectorAll<HTMLElement>('button[aria-haspopup="listbox"][data-options]'))) listboxButton(doc, b);
  for (const m of Array.from(doc.querySelectorAll<HTMLElement>('mat-select[data-options]'))) matSelect(doc, m);
  for (const t of Array.from(doc.querySelectorAll<HTMLInputElement>('input[role="combobox"][data-options]'))) typeahead(doc, t);
  for (const host of Array.from(doc.querySelectorAll<HTMLElement>('[data-shadow]'))) shadowControl(doc, host);
  return { doc, win: d.window };
}

/** typing renders the matching options a tick later; clicking one shows it as the single value and empties the input. */
function reactSelect(doc: Document, shell: HTMLElement) {
  const options = shell.dataset.options!.split('|');
  const input = shell.querySelector('input')!;
  const id = input.id || `rs${Math.random().toString(36).slice(2)}`;
  input.addEventListener('input', () => {
    shell.querySelector('[role=listbox]')?.remove();
    const typed = input.value.toLowerCase();
    const list = doc.createElement('div');
    list.id = `${id}-listbox`;
    list.setAttribute('role', 'listbox');
    for (const o of options.filter((o) => !typed || o.toLowerCase().includes(typed))) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'option');
      el.textContent = o;
      el.addEventListener('click', () => {
        shell.querySelector('.select__single-value')?.remove();
        const sv = doc.createElement('div');
        sv.className = 'select__single-value';
        sv.textContent = o;
        (shell.querySelector('.select__value-container') ?? shell).prepend(sv);
        list.remove();
        input.value = '';
      });
      list.appendChild(el);
    }
    input.setAttribute('aria-controls', list.id);
    setTimeout(() => shell.appendChild(list), 10);
  });
}

export const shown = (doc: Document, inputId: string) => doc.getElementById(inputId)?.closest('.select-shell')?.querySelector('.select__single-value')?.textContent ?? '';
export const PDF = { name: 'Arjun_Rao_Resume.pdf', type: 'application/pdf', size: 3, data: Buffer.from('%PDF').toString('base64'), updatedAt: '' };

/** Workday: a button that opens a listbox under it; picking an option puts its text on the button. */
function listboxButton(doc: Document, b: HTMLElement) {
  const options = b.dataset.options!.split('|');
  b.addEventListener('click', () => {
    doc.querySelectorAll('ul[data-lb]').forEach((u) => u.remove());
    const ul = doc.createElement('ul');
    ul.setAttribute('role', 'listbox');
    ul.setAttribute('data-lb', '1');
    for (const o of options) {
      const li = doc.createElement('li');
      li.setAttribute('role', 'option');
      li.textContent = o;
      li.addEventListener('click', () => { b.textContent = o; ul.remove(); });
      ul.appendChild(li);
    }
    b.insertAdjacentElement('afterend', ul);
  });
}

/** Angular Material: clicking the select opens an overlay at the end of <body> with mat-option rows. */
function matSelect(doc: Document, m: HTMLElement) {
  const options = m.dataset.options!.split('|');
  m.addEventListener('click', () => {
    doc.querySelector('.cdk-overlay-pane')?.remove();
    const pane = doc.createElement('div');
    pane.className = 'cdk-overlay-pane';
    const box = doc.createElement('div');
    box.setAttribute('role', 'listbox');
    for (const o of options) {
      const opt = doc.createElement('mat-option');
      opt.setAttribute('role', 'option');
      opt.textContent = o;
      opt.addEventListener('click', () => {
        const val = m.querySelector('.mat-select-value')!;
        val.innerHTML = '';
        const t = doc.createElement('span');
        t.className = 'mat-select-value-text';
        t.textContent = o;
        val.appendChild(t);
        pane.remove();
      });
      box.appendChild(opt);
    }
    pane.appendChild(box);
    doc.body.appendChild(pane);
  });
}

/** A plain autocomplete: typing lists matches in a listbox right after the input. */
function typeahead(doc: Document, input: HTMLInputElement) {
  const options = input.dataset.options!.split('|');
  input.addEventListener('input', () => {
    input.parentElement!.querySelector('[role=listbox]')?.remove();
    if (!input.value) return;
    const list = doc.createElement('ul');
    list.id = `${input.id}-lb`;
    list.setAttribute('role', 'listbox');
    for (const o of options.filter((o) => o.toLowerCase().includes(input.value.toLowerCase()))) {
      const li = doc.createElement('li');
      li.setAttribute('role', 'option');
      li.textContent = o;
      li.addEventListener('click', () => { input.value = o; list.remove(); });
      list.appendChild(li);
    }
    input.setAttribute('aria-controls', list.id);
    setTimeout(() => input.insertAdjacentElement('afterend', list), 10);
  });
}

/** SmartRecruiters: <spl-*> custom element whose control lives in an open shadow root; the label is an attribute. */
function shadowControl(doc: Document, host: HTMLElement) {
  const spec = JSON.parse(host.dataset.shadow!);
  const root = host.attachShadow({ mode: 'open' });
  const el = doc.createElement(spec.tag);
  el.id = spec.id;
  if (spec.type) el.setAttribute('type', spec.type);
  if (spec.required) el.setAttribute('aria-required', 'true');
  for (const o of spec.options ?? []) {
    const opt = doc.createElement('option');
    opt.value = o;
    opt.textContent = o;
    el.appendChild(opt);
  }
  root.appendChild(el);
}

/** What the user sees as the value of a Workday button / Material select / combobox, or the input's value. */
export function visibleValue(doc: Document, sel: string): string {
  const el = doc.querySelector(sel) as HTMLElement | null;
  if (!el) return '';
  if (el.tagName === 'BUTTON') return /^select/i.test(el.textContent ?? '') ? '' : (el.textContent ?? '').trim();
  if (el.tagName === 'MAT-SELECT') return el.querySelector('.mat-select-value-text')?.textContent ?? '';
  if (el.tagName === 'SELECT') { const s = el as HTMLSelectElement; return s.value ? s.options[s.selectedIndex].text : ''; }
  const shell = el.closest('.select-shell');
  if (shell) return shell.querySelector('.select__single-value')?.textContent ?? '';
  return (el as HTMLInputElement).value ?? '';
}
export const checkedLabel = (doc: Document, name: string) => (doc.querySelector(`input[name="${name}"]:checked`)?.closest('label')?.textContent ?? doc.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? '').trim();
