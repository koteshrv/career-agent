import { defineContentScript } from 'wxt/utils/define-content-script';
import { request, BridgeError } from '../src/lib/messages';
import type { AutofillResult } from '../src/types';

const ATS_HOST = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com)$/;
const ATS_FRAME = 'iframe[src*="greenhouse.io"],iframe[src*="lever.co"],iframe[src*="ashbyhq.com"],iframe[src*="myworkdayjobs.com"]';
const OWN = /(^|\.)careeragent\.fyi$/;

const CSS = `
:host { all: initial; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 10px; cursor: pointer; background: #171717; color: #fff;
  border-radius: 999px; padding: 8px 16px 8px 8px; font: 500 13px/1.2 'Google Sans', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  box-shadow: 0 8px 24px -6px rgba(0,0,0,.45); max-width: 320px; }
button:hover { background: #262626; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
button[disabled] { cursor: progress; }
svg { flex: none; display: block; }
span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@keyframes go { from { transform: translateX(-5px); opacity: 0; } 55% { opacity: 1; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .busy path { transform-box: view-box; animation: go .9s cubic-bezier(.2,.7,.2,1) infinite; }
  .busy path:first-child { animation-delay: .12s; }
}`;
const MARK = `<svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6.5" fill="#fff"/><path d="M7.5 12.5 12 8l4.5 4.5M7.5 17.5 12 13l4.5 4.5" fill="none" stroke="#171717" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * One fixed button at the bottom right of the top-level page, on its own shadow-DOM layer, so scrolling never moves it
 * (company career pages embed the form in a page-tall iframe, where nothing inside the frame can stay put).
 * It appears only where autofill applies: an ATS page, or a page that embeds an ATS form frame. It reads nothing
 * and sends nothing until clicked.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    if (window !== window.top || OWN.test(location.hostname)) return;
    let host: HTMLElement | null = null;

    const mount = () => {
      if (host) return;
      host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${CSS}</style><button type="button" title="Autofill this application (Alt+Shift+F)">${MARK}<span>Autofill with CareerAgent</span></button>`;
      const btn = shadow.querySelector('button')!;
      const label = shadow.querySelector('span')!;
      const set = (text: string, busy: boolean) => {
        label.textContent = text;
        btn.classList.toggle('busy', busy);
        btn.disabled = busy;
      };
      btn.addEventListener('click', async () => {
        set('Reading the form', true);
        const t = setTimeout(() => set('Writing your answers', true), 4000);
        try {
          const r = await request<AutofillResult>({ type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }, 120_000);
          set(r.message || (r.success ? 'Done' : 'Nothing to fill'), false);
        } catch (e) {
          set(e instanceof BridgeError ? e.message : 'Autofill failed. Reload and try again.', false);
        }
        clearTimeout(t);
        setTimeout(() => set('Autofill with CareerAgent', false), 8000);
      });
      document.documentElement.appendChild(host);
    };

    const applies = () => ATS_HOST.test(location.hostname) || !!document.querySelector(ATS_FRAME);
    if (applies()) return mount();
    // Embedded forms often arrive late: watch for the frame for a while, then stop.
    const mo = new MutationObserver(() => { if (applies()) { mo.disconnect(); mount(); } });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 30_000);
  },
});
