/** Finds the human-readable question attached to a form control. */
export function detectQuestionText(control: HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement): string {
  // Inside a web component, ids and label[for] resolve in its shadow root.
  const doc = control.getRootNode() as Document | ShadowRoot;
  if (control.id) {
    const label = doc.querySelector(`label[for="${control.id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`);
    if (label?.textContent?.trim()) return label.textContent.trim().replace(/\s+/g, ' ');
  }
  const parentLabel = control.closest('label');
  if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim().replace(/\s+/g, ' ');

  const labelledBy = control.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map((id) => doc.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
    if (text) return text.replace(/\s+/g, ' ');
  }

  // A web component that takes its label as an attribute (<spl-input label="First name">), or its light-DOM label.
  for (let host = (doc as ShadowRoot).host; host; host = ((host.getRootNode() as ShadowRoot).host as Element | undefined)!) {
    const t = host.getAttribute('label') || host.getAttribute('aria-label') || host.querySelector(':scope > label, :scope > [slot="label"]')?.textContent;
    if (t?.trim()) return t.trim().replace(/\s+/g, ' ');
  }

  // The nearest container with label-like text before the control (Ashby's location combobox has no id or label[for]).
  let container: Element | null = control.closest('div, section, fieldset, tr, td, li');
  for (let depth = 0; container && depth < 4; depth++, container = container.parentElement?.closest('div, section, fieldset, tr, td, li') ?? null) {
    for (const h of Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, label, p, strong, span, dt, th, [class*="label" i], [class*="question" i], [class*="caption" i]'))) {
      if (depth > 0 && !(h.compareDocumentPosition(control) & 4 /* control follows */)) continue;
      if (depth > 0 && h.querySelector('input, select, textarea')) continue;
      const text = h.textContent?.trim() || '';
      if (text.length > 1 && text.length < 240 && (depth > 0 || text.length > 5) && !/characters remaining|optional$|^-+ ?none ?-+$|^(select|choose)\b|^--/i.test(text)) return text.replace(/\s+/g, ' ');
    }
  }
  const aria = control.getAttribute('aria-label');
  if (aria && aria.length > 5) return aria.trim();
  if ('placeholder' in control && control.placeholder && control.placeholder.length > 5 && !/^(start typing|type here|select|search|enter)\b/i.test(control.placeholder)) return control.placeholder.trim();
  return '';
}
