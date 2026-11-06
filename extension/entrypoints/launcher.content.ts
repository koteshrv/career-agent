import { defineContentScript } from 'wxt/utils/define-content-script';
import { request, BridgeError } from '../src/lib/messages';
import { scorePage, aiStatus, type PageScore } from '../src/lib/ai-client';
import { extractJobDetails } from '../src/lib/extractors';
import type { AutofillResult } from '../src/types';

const ATS_HOST = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com)$/;
const ATS_FRAME = 'iframe[src*="greenhouse.io"],iframe[src*="lever.co"],iframe[src*="ashbyhq.com"],iframe[src*="myworkdayjobs.com"]';
const OWN = /(^|\.)careeragent\.fyi$/;
const FONT = 'CareerAgent Google Sans';

// Same palette as the dashboard: white surfaces, near-black ink, one hairline. Nothing else.
const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: '${FONT}', system-ui, sans-serif; }
.wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; color: #171717; }
button { all: unset; box-sizing: border-box; cursor: pointer; font: 500 13px/1.2 '${FONT}', system-ui, sans-serif; }
button:focus-visible { outline: 2px solid #171717; outline-offset: 2px; }
.pill { display: flex; align-items: center; gap: 10px; background: #fff; border: 1px solid rgba(0,0,0,.14); border-radius: 999px;
  padding: 6px 16px 6px 6px; box-shadow: 0 10px 28px -8px rgba(0,0,0,.35); }
.pill:hover { background: #fafafa; }
.pill span { white-space: nowrap; }
.card { width: 300px; background: #fff; border: 1px solid rgba(0,0,0,.14); border-radius: 16px; padding: 16px;
  box-shadow: 0 18px 44px -12px rgba(0,0,0,.4); display: flex; flex-direction: column; gap: 12px; font-size: 13px; line-height: 1.45; }
.wm { font-weight: 500; color: #707070; letter-spacing: -0.02em; white-space: nowrap; }
.wm b { font-weight: 600; color: #171717; }
.wm i { font-style: normal; }
.card[hidden] { display: none; }
.head { display: flex; align-items: center; gap: 10px; font-weight: 500; font-size: 14px; }
.head .x { margin-left: auto; color: #737373; font-size: 18px; line-height: 1; padding: 2px 6px; }
p { margin: 0; color: #525252; }
.cost { display: flex; justify-content: space-between; align-items: baseline; border-top: 1px solid rgba(0,0,0,.1); padding-top: 10px; color: #525252; }
.cost b { color: #171717; font-weight: 500; font-size: 14px; }
.go { background: #171717; color: #fff; text-align: center; padding: 10px 14px; border-radius: 10px; }
.go:hover { background: #262626; }
.go[disabled] { opacity: .5; cursor: progress; }
.state { color: #171717; }
[hidden] { display: none !important; }
.fit { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid rgba(0,0,0,.1); padding-top: 10px; }
.fit-row { display: flex; justify-content: space-between; align-items: baseline; color: #525252; }
.fit-row b { color: #171717; font-weight: 600; font-size: 15px; }
.fit-why { font-size: 12px; }
.ghost { text-align: center; padding: 9px 14px; border: 1px solid rgba(0,0,0,.14); border-radius: 10px; background: #fff; }
.ghost:hover { background: #fafafa; }
.ghost[disabled] { opacity: .5; cursor: progress; }
svg { flex: none; display: block; }
@keyframes go { from { transform: translateX(-5px); opacity: 0; } 55% { opacity: 1; } to { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .busy path { transform-box: view-box; animation: go .9s cubic-bezier(.2,.7,.2,1) infinite; }
  .busy path:first-child { animation-delay: .12s; }
}`;

/** The website logo: two chevrons (first half-tone) on a white tile. */
const mark = (size: number) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#fff" stroke="#000" stroke-opacity=".16"/><g fill="none" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" stroke="#111"><path d="M6.4 6.6 11.8 12l-5.4 5.4" stroke-opacity=".5"/><path d="M12.4 6.6 17.8 12l-5.4 5.4"/></g></svg>`;

/**
 * One fixed button at the bottom right of the top-level page, on its own shadow-DOM layer, so scrolling never moves it
 * (company career pages embed the form in a page-tall iframe, where nothing inside the frame can stay put).
 * Appears only where autofill applies: an ATS page, or a page that embeds an ATS form frame. Clicking it opens a card
 * with the expected AI credits; nothing is read or sent until Autofill is pressed there.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    if (window !== window.top || OWN.test(location.hostname)) return;
    let host: HTMLElement | null = null;

    const mount = () => {
      if (host) return;
      // @font-face does not apply inside a shadow root: declare it on the page (under a private family name).
      const font = document.createElement('style');
      font.textContent = `@font-face{font-family:'${FONT}';font-weight:100 900;font-display:swap;src:url('${chrome.runtime.getURL('fonts/google-sans.woff2' as never)}') format('woff2');}`;
      document.head.appendChild(font);

      host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${CSS}</style>
<div class="wrap">
  <div class="card" hidden role="dialog" aria-label="CareerAgent autofill">
    <div class="head">${mark(28)}<span class="wm">career<b>agent</b><i>.fyi</i></span><button class="x" aria-label="Close">×</button></div>
    <p class="msg">Autofill this application. Fills your details, picks dropdown and yes/no answers, and drafts the written questions from your profile and resume. You review everything before submitting.</p>
    <div class="fit" hidden><div class="fit-row"><span class="fit-label">Your fit</span><b class="fit-score"></b></div><p class="fit-why"></p></div>
    <button class="ghost" hidden>Score this job · 0.5 credits</button>
    <div class="cost"><span>Expected AI use</span><b>up to 0.5 credits</b></div>
    <button class="go">Autofill</button>
  </div>
  <button class="pill" title="Autofill this application (Alt+Shift+F)">${mark(28)}<span class="wm">career<b>agent</b><i>.fyi</i></span></button>
</div>`;
      const $ = <T extends Element>(q: string) => shadow.querySelector(q) as T;
      const card = $<HTMLElement>('.card'), pill = $<HTMLButtonElement>('.pill'), go = $<HTMLButtonElement>('.go');
      const msg = $<HTMLElement>('.msg'), cost = $<HTMLElement>('.cost'), costLabel = $<HTMLElement>('.cost span'), costValue = $<HTMLElement>('.cost b'), headMark = $<SVGElement>('.head .mark');
      const idle = msg.textContent!;
      let running = false;

      const busy = (on: boolean) => { headMark.classList.toggle('busy', on); pill.querySelector('.mark')!.classList.toggle('busy', on); };
      // Fit: a score the account already holds shows for free; otherwise the user may pay 0.5 credit to score this page.
      const fit = $<HTMLElement>('.fit'), scoreBtn = $<HTMLButtonElement>('.ghost');
      const LABEL = { PASS: 'good fit', MARGINAL: 'partial fit', FAIL: 'weak fit' } as const;
      let page: { url: string; title: string; company: string; location?: string; description: string } | null = null;
      // The job text of this page; on an application page that has none, the one read on the job page of the same site.
      const KEY = 'careeragent-jd:' + location.hostname;
      const readPage = () => {
        const take = (title: string, company: string, loc: string | undefined, description: string) => ({ url: location.href, title, company: company || document.title, location: loc || undefined, description: description.slice(0, 12000) });
        try {
          const d = extractJobDetails(location.href, document);
          if (d?.title && (d.description ?? '').length >= 200) page = take(d.title, d.company || '', d.location || undefined, d.description!);
        } catch {}
        if (!page) { // unknown layout: the heading and the page's own text
          const text = ((document.querySelector('main, article, [role="main"]') as HTMLElement | null) ?? document.body).innerText?.replace(/\s+/g, ' ').trim() ?? '';
          const h1 = document.querySelector('h1')?.textContent?.trim() ?? '';
          if (h1 && text.length >= 600 && /responsibilit|requirement|qualification|experience|skills|about the (role|job)/i.test(text)) page = take(h1, '', undefined, text);
        }
        try {
          if (page) sessionStorage.setItem(KEY, JSON.stringify(page));
          else { const saved = sessionStorage.getItem(KEY); if (saved) page = JSON.parse(saved); }
        } catch {}
        return page;
      };
      try { readPage(); } catch {} // remembered now, so a separate application page can still be scored
      const showFit = (r: PageScore) => {
        if (!r.found || !r.result) return;
        const { score, verdict, reason, gaps } = r.result;
        $<HTMLElement>('.fit-label').textContent = r.cached ? 'Your fit (already scored)' : 'Your fit';
        $<HTMLElement>('.fit-score').textContent = `${score}% · ${LABEL[verdict]}`;
        $<HTMLElement>('.fit-why').textContent = [reason, gaps.length ? `Missing: ${gaps.slice(0, 3).join(', ')}.` : ''].filter(Boolean).join(' ');
        fit.hidden = false; scoreBtn.hidden = true;
      };
      let checked = false;
      const checkFit = async () => {
        checked = true;
        try {
          if (!(await aiStatus()).ai || !readPage()) return;
          const r = await scorePage(page!, true);
          if (r.found) showFit(r); else scoreBtn.hidden = false;
        } catch {} // signed out or offline: the card still autofills
      };
      scoreBtn.addEventListener('click', async () => {
        if (!page) return;
        scoreBtn.disabled = true; scoreBtn.textContent = 'Scoring…'; busy(true);
        try { showFit(await scorePage(page, false)); }
        catch (e) { scoreBtn.textContent = 'Score this job · 0.5 credits'; msg.textContent = e instanceof BridgeError ? e.message : 'Could not score this job. Try again.'; }
        busy(false); scoreBtn.disabled = false;
      });
      pill.addEventListener('click', () => { card.hidden = !card.hidden; if (!card.hidden && !checked) void checkFit(); });
      $<HTMLElement>('.x').addEventListener('click', () => { card.hidden = true; });
      go.addEventListener('click', async () => {
        if (running) return;
        running = true;
        go.disabled = true; cost.hidden = true; busy(true);
        costLabel.textContent = 'Expected AI use'; costValue.textContent = 'up to 0.5 credits';
        msg.classList.add('state'); msg.textContent = 'Reading the form…';
        const t = setTimeout(() => { msg.textContent = 'Writing your answers…'; }, 4000);
        try {
          const r = await request<AutofillResult>({ type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }, 120_000);
          msg.textContent = (r.message || (r.success ? 'Done.' : 'Nothing to fill on this page.')).replace(/ Used \d+ AI requests?, up to [\d.]+ credits?\./, '');
          const n = r.aiRequests ?? 0;
          costLabel.textContent = 'AI used this run';
          costValue.textContent = n ? `${n} request${n > 1 ? 's' : ''} · up to ${n * 0.25} credits` : 'none · 0 credits';
        } catch (e) {
          costLabel.textContent = 'AI used this run'; costValue.textContent = 'unknown (the run failed)';
          msg.textContent = e instanceof BridgeError ? e.message : 'Autofill failed. Reload the page and try again.';
        }
        clearTimeout(t); busy(false);
        go.textContent = 'Autofill again'; go.disabled = false; cost.hidden = false; running = false;
        msg.classList.remove('state');
        if (!msg.textContent) msg.textContent = idle;
      });
      document.documentElement.appendChild(host);
      // Pages that hydrate the whole document (Greenhouse's job boards) drop nodes they did not render: put the button back.
      const keep = () => { if (host && !host.isConnected) document.documentElement.appendChild(host); };
      new MutationObserver(keep).observe(document, { childList: true, subtree: true });
      const iv = setInterval(keep, 1000);
      setTimeout(() => clearInterval(iv), 30_000);
    };

    const applies = () => ATS_HOST.test(location.hostname) || !!document.querySelector(ATS_FRAME);
    if (applies()) return mount();
    // Embedded forms often arrive late: watch for the frame for a while, then stop.
    const mo = new MutationObserver(() => { if (applies()) { mo.disconnect(); mount(); } });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 30_000);
  },
});
