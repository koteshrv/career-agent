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
