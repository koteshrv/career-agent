import { request } from '../messages';
import { FONT, loadFont } from './font';
import type { AutofillResult, JobDetails } from '../../types';

/**
 * A small corner control on application pages: autofill with its fill report, the resume that will be attached,
 * save to pipeline, open the dashboard. Shadow DOM so host CSS cannot touch it; dismissable for the tab session.
 */
const HIDE_KEY = 'careeragent_panel_hidden';
const MARK = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6.5" fill="#171717"/><path d="M7.5 12.5 12 8l4.5 4.5M7.5 17.5 12 13l4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const RESUME = /resume|\bcv\b|curriculum/i;
/** A job application form: a resume/CV upload, or an email form on an apply page that mentions a resume. A chat box or search form is not. */
export function looksLikeApplicationPage(doc: Document): boolean {
  const upload = Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="file"]')).some((f) =>
    RESUME.test([f.name, f.id, f.getAttribute('aria-label'), f.closest('label, fieldset, section, div')?.textContent?.slice(0, 200)].join(' ')));
  if (upload) return true;
  return Boolean(doc.querySelector('form input[type="email"]')) && /apply|application|careers?|jobs?/i.test(doc.title + doc.location?.pathname) && RESUME.test(doc.body?.innerText?.slice(0, 20000) ?? '');
}

export function initPanel(getJob: () => JobDetails | null) {
  if (!looksLikeApplicationPage(document)) {
    // Client-rendered boards (Greenhouse's new job-boards UI) add the form after document_idle.
    const obs = new MutationObserver(() => {
      if (!looksLikeApplicationPage(document)) return;
      obs.disconnect();
      initPanel(getJob);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 30_000);
    return;
  }
  try { if (sessionStorage.getItem(HIDE_KEY) === '1') return; } catch {}
  if (document.getElementById('careeragent-panel-host')) return;

  const host = document.createElement('div');
  host.id = 'careeragent-panel-host';
  loadFont();
  // Full-height strip on the right edge; only the tab and the open drawer take clicks.
  host.style.cssText = 'position:fixed;top:0;right:0;bottom:0;width:0;z-index:2147483646;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: ${FONT}, 'Google Sans', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
      .fab { position:absolute; right:16px; bottom:16px; width:48px; height:48px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:50%; border:1px solid #d0d0d0; background:#fff; cursor:pointer; box-shadow:0 6px 18px -4px rgba(0,0,0,.35); }
      .fab:hover { background:#f4f4f4; }
      .fab svg { width:26px; height:26px; }
      .fab::before { content:''; position:absolute; inset:0; border-radius:50%; box-shadow:0 0 0 0 rgba(23,23,23,.35); animation:ring 2.4s ease-out infinite; }
      @keyframes ring { 70%,100% { box-shadow:0 0 0 12px rgba(23,23,23,0); } }
      .fab.busy::after { content:''; position:absolute; inset:-4px; border-radius:50%; border:3px solid transparent; border-top-color:#171717; animation:spin .8s linear infinite; }
      @keyframes spin { to { transform:rotate(360deg); } }
      .panel { position:absolute; bottom:76px; right:16px; width:330px; max-width:calc(100vw - 32px); max-height:calc(100vh - 92px); border-radius:14px; border:1px solid #e9e9e9; transform:translateX(calc(100% + 24px)); visibility:hidden; transition:transform .2s ease, visibility 0s .2s; background:#fff; color:#171717; box-shadow:0 16px 40px -12px rgba(0,0,0,.4); overflow:auto; }
      .panel.open { transform:none; visibility:visible; transition:transform .2s ease; }
      @media (prefers-reduced-motion: reduce) { .panel { transition:none; } .fab.busy::after { animation-duration:3s; } .fab::before { animation:none; } }
      .head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; padding:12px 14px; border-bottom:1px solid #e9e9e9; }
      .title { font-size:13px; font-weight:500; line-height:1.3; }
      .sub { font-size:12px; color:#707070; margin-top:2px; }
      .x { border:0; background:none; color:#707070; cursor:pointer; font-size:16px; line-height:1; padding:2px 4px; }
      .body { padding:12px 14px; display:flex; flex-direction:column; gap:8px; }
      .btn { display:flex; align-items:center; justify-content:center; gap:6px; height:36px; width:100%; border-radius:8px; border:1px solid #d0d0d0; background:#fff; color:#171717; font:500 13px/1 inherit; cursor:pointer; }
      .btn.primary { background:#171717; color:#fff; border-color:#171717; }
      .btn:disabled { opacity:.5; cursor:default; }
      .line { font-size:12px; color:#707070; }
      .line b { color:#171717; font-weight:500; }
      .report { border:1px solid #e9e9e9; border-radius:8px; padding:8px 10px; font-size:12px; max-height:45vh; overflow:auto; }
      .report h4 { margin:0 0 4px; font-size:12px; font-weight:500; }
      .report ul { margin:0 0 6px; padding-left:16px; color:#444; }
      .report li { margin:1px 0; }
      .ok { color:#15803d; } .warn { color:#b45309; }
      .foot { display:flex; justify-content:space-between; align-items:center; padding:8px 14px 10px; font-size:11px; color:#707070; }
      .foot a { color:#171717; text-decoration:none; font-weight:500; }
      kbd { font-family: ui-monospace, Menlo, monospace; font-size:10px; border:1px solid #d0d0d0; border-radius:4px; padding:1px 4px; }
    </style>
    <div class="panel" role="dialog" aria-label="CareerAgent">
      <div class="head">
        <div><div class="title"></div><div class="sub"></div></div>
        <button class="x" aria-label="Close" title="Close">×</button>
      </div>
      <div class="body">
        <button class="btn primary autofill">Autofill this application</button>
        <div class="line resume">Checking the resume for uploads…</div>
        <div class="report" hidden></div>
        <button class="btn save">Save to pipeline</button>
      </div>
      <div class="foot"><span><kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> also fills</span><a href="https://careeragent.fyi" target="_blank" rel="noreferrer">Open dashboard</a></div>
    </div>
    <button class="fab" aria-expanded="false" aria-label="CareerAgent" title="CareerAgent">${MARK}</button>
  `;
  document.body.appendChild(host);
  // In an embedded form (a Greenhouse iframe on the employer's page) the frame can be page-tall: pin the host to the
  // part of the frame the visitor can see (cross-origin frames still get a clipped intersectionRect).
  if (window !== window.top) {
    const t = Array.from({ length: 1001 }, (_, i) => i / 1000);
    new IntersectionObserver((es) => {
      const r = es[es.length - 1].intersectionRect;
      if (!r.height) return;
      host.style.top = `${r.top + window.scrollY}px`;
      host.style.bottom = 'auto';
      host.style.height = `${r.height}px`;
      host.style.position = 'absolute';
    }, { threshold: t }).observe(document.documentElement);
  }
  // A React hydration fallback (seen on Greenhouse's job boards) re-renders the whole document and drops the host.
  let dismissed = false;
  new MutationObserver(() => {
    if (!dismissed && !host.isConnected && document.body) document.body.appendChild(host);
  }).observe(document.documentElement, { childList: true, subtree: true });

  const $ = <T extends Element>(sel: string) => shadow.querySelector(sel) as T;
  const panel = $<HTMLDivElement>('.panel');
  const fab = $<HTMLButtonElement>('.fab');
  const title = $<HTMLDivElement>('.title');
  const sub = $<HTMLDivElement>('.sub');
  const autofillBtn = $<HTMLButtonElement>('.autofill');
  const saveBtn = $<HTMLButtonElement>('.save');
  const resumeLine = $<HTMLDivElement>('.resume');
  const report = $<HTMLDivElement>('.report');

  const refreshJob = () => {
    const job = getJob();
    title.textContent = job?.title || 'This application';
    sub.textContent = job?.company ? `${job.company}${job.location ? ` · ${job.location}` : ''}` : window.location.hostname;
  };

  const refreshResume = () => {
    request<{ name: string } | null>({ type: 'GET_UPLOAD_RESUME' })
      .then((r) => { resumeLine.innerHTML = r ? `Resume for uploads: <b></b>` : 'No resume set for uploads. Add one in the extension popup or the dashboard.'; if (r) resumeLine.querySelector('b')!.textContent = r.name; })
      .catch(() => { resumeLine.textContent = ''; });
  };

  fab.addEventListener('click', () => {
    const open = !panel.classList.contains('open');
    panel.classList.toggle('open', open);
    fab.setAttribute('aria-expanded', String(open));
    if (open) { refreshJob(); refreshResume(); }
  });
  $<HTMLButtonElement>('.x').addEventListener('click', () => {
    panel.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
  });

  autofillBtn.addEventListener('click', async () => {
    autofillBtn.disabled = true;
    fab.classList.add('busy');
    autofillBtn.textContent = 'Filling…';
    report.hidden = true;
    try {
      const r = await request<AutofillResult & { tracked?: boolean }>({ type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }, 30_000);
      const rep = r.report ?? { filled: [], empty: [] };
      const li = (items: string[]) => items.map((t) => `<li></li>`).join('');
      report.innerHTML = `
        <h4><span class="ok">${rep.filled.length} filled</span>${rep.empty.length ? ` · <span class="warn">${rep.empty.length} required still empty</span>` : ''}${r.tracked ? ' · added to pipeline' : ''}</h4>
        ${r.aiRequests ? `<div class="line">AI used: ${r.aiRequests} ${r.aiRequests === 1 ? 'request' : 'requests'}, up to ${r.aiRequests * 0.25} ${r.aiRequests * 0.25 === 1 ? 'credit' : 'credits'}.</div>` : ''}
        ${rep.empty.length ? `<ul class="empty">${li(rep.empty)}</ul>` : ''}
        ${rep.filled.length ? `<ul class="filled">${li(rep.filled.map((f) => f.label))}</ul>` : '<div>Nothing recognised on this page.</div>'}`;
      report.querySelectorAll('.empty li').forEach((el, i) => { el.textContent = rep.empty[i]; (el as HTMLElement).className = 'warn'; });
      report.querySelectorAll('.filled li').forEach((el, i) => { el.textContent = `${rep.filled[i].label}: ${rep.filled[i].value}`; });
      report.hidden = false;
    } catch (e: unknown) {
      report.textContent = e instanceof Error ? e.message : String(e);
      report.hidden = false;
    } finally {
      autofillBtn.disabled = false;
      fab.classList.remove('busy');
      autofillBtn.textContent = 'Autofill again';
    }
  });

  saveBtn.addEventListener('click', async () => {
    const job = getJob();
    if (!job) { saveBtn.textContent = 'No posting details on this page'; return; }
    saveBtn.disabled = true;
    try {
      await request<{ saved: boolean }>({ type: 'SAVE_JOB', job });
      saveBtn.textContent = 'In pipeline';
    } catch (e: unknown) {
      saveBtn.disabled = false;
      saveBtn.textContent = e instanceof Error ? e.message : 'Could not save';
    }
  });
}
