/** CareerAgent look for the buttons we add to other sites (LinkedIn, Naukri): our font, mark and ink-on-white pill. */
const FONT = 'CA Google Sans';
const NS = 'http://www.w3.org/2000/svg';
/** The mark, built node by node: LinkedIn enforces Trusted Types, so innerHTML would throw there. */
function mark(): SVGElement {
  const el = (n: string, a: Record<string, string>, parent?: Element) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); parent?.appendChild(e); return e; };
  const svg = el('svg', { width: '16', height: '16', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.style.flex = 'none';
  el('rect', { x: '.5', y: '.5', width: '23', height: '23', rx: '6.5', fill: '#fff' }, svg);
  const g = el('g', { fill: 'none', 'stroke-width': '2.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', stroke: '#0b0b0b' }, svg);
  el('path', { d: 'M6.4 6.6 11.8 12l-5.4 5.4', 'stroke-opacity': '.5' }, g);
  el('path', { d: 'M12.4 6.6 17.8 12l-5.4 5.4' }, g);
  return svg;
}

export function installBrand(): void {
  if (document.getElementById('ca-brand')) return;
  const s = document.createElement('style');
  s.id = 'ca-brand';
  s.textContent = `@font-face{font-family:'${FONT}';font-weight:100 900;font-display:swap;src:url('${chrome.runtime.getURL('fonts/google-sans.woff2')}') format('woff2');}
.ca-queue-btn,.ca-save-btn{display:inline-flex!important;align-items:center;gap:8px;height:32px;padding:0 14px 0 8px!important;border:0!important;border-radius:999px!important;background:#fff!important;color:#0b0b0b!important;box-shadow:inset 0 0 0 1px #d4d4d4;font:500 14px/1 '${FONT}',system-ui,sans-serif!important;letter-spacing:-.01em;cursor:pointer;white-space:nowrap;text-transform:none!important;transition:background .15s}
.ca-queue-btn:hover,.ca-save-btn:hover{background:#f4f4f5!important}
.ca-queue-btn[data-done="true"],.ca-save-btn[data-done="true"]{background:#dcfce7!important;color:#14532d!important}
.ca-queue-btn[disabled],.ca-save-btn[disabled]{opacity:.7;cursor:progress}`;
  (document.head ?? document.documentElement).appendChild(s);
}

export const label = (btn: HTMLElement, text: string) => {
  const span = document.createElement('span');
  span.textContent = text;
  btn.replaceChildren(mark(), span);
};
