/** CareerAgent look for the buttons we add to other sites (LinkedIn, Naukri): our font, mark and ink-on-white pill. */
const FONT = 'CareerAgent Google Sans';
export const MARK = `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style="flex:none"><rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#fff"/><g fill="none" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" stroke="#111"><path d="M6.4 6.6 11.8 12l-5.4 5.4" stroke-opacity=".5"/><path d="M12.4 6.6 17.8 12l-5.4 5.4"/></g></svg>`;

export function installBrand(): void {
  if (document.getElementById('ca-brand')) return;
  const s = document.createElement('style');
  s.id = 'ca-brand';
  s.textContent = `@font-face{font-family:'${FONT}';font-weight:100 900;font-display:swap;src:url('${chrome.runtime.getURL('fonts/google-sans.woff2' as never)}') format('woff2');}
.ca-queue-btn,.ca-save-btn{display:inline-flex!important;align-items:center;gap:8px;height:32px;padding:0 14px 0 8px!important;border:0!important;border-radius:999px!important;background:#171717!important;color:#fff!important;font:500 14px/1 '${FONT}',system-ui,sans-serif!important;letter-spacing:-.01em;cursor:pointer;white-space:nowrap;text-transform:none!important;transition:background .15s}
.ca-queue-btn:hover,.ca-save-btn:hover{background:#404040!important}
.ca-queue-btn[data-done="true"],.ca-save-btn[data-done="true"]{background:#15803d!important}
.ca-queue-btn[disabled],.ca-save-btn[disabled]{opacity:.7;cursor:progress}`;
  (document.head ?? document.documentElement).appendChild(s);
}

export const label = (btn: HTMLElement, text: string) => { btn.innerHTML = `${MARK}<span>${text}</span>`; };
