import { defineContentScript } from 'wxt/utils/define-content-script';
import { extractJobDetails } from '../src/lib/extractors';
import { executeAutofill, draftWithBackend } from '../src/lib/autofill';
import { matchSkills } from '../src/lib/autofill/extras';
import { initInlineAIHelper } from '../src/lib/inline';
import { initPanel, looksLikeApplicationPage } from '../src/lib/inline/panel';
import { listen, request } from '../src/lib/messages';
import { initSubmitWatch } from '../src/lib/submit-watch';
import { answersToLearn } from '../src/lib/autofill/learn';

declare global {
  interface Window {
    __careeragentContentLoaded?: boolean;
  }
}

const MARK = `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6.5" fill="#171717"/><path d="M7.5 12.5 12 8l4.5 4.5M7.5 17.5 12 13l4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function showToast(text: string) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .t { display:flex; align-items:center; gap:10px; background:#161a20; color:#e6e9ee; border:1px solid #262b33; border-radius:10px; padding:10px 14px; font: 500 13px/1.3 'Google Sans Variable', 'Google Sans', system-ui, sans-serif; box-shadow: 0 12px 32px -8px rgba(15,20,25,.4); max-width: 320px; }
      .t span { color:#8c94a1; font-weight:400; display:block; margin-top:2px; }
    </style>
    <div class="t">${MARK}<div>Added to your pipeline<span></span></div></div>`;
  shadow.querySelector('span')!.textContent = text;
  document.body.appendChild(host);
  setTimeout(() => host.remove(), 4500);
}

export default defineContentScript({
  // Static injection only on ATS hosts. Everything else (LinkedIn, company career sites)
  // is injected on demand from the popup via activeTab + chrome.scripting.
  matches: ['*://*.greenhouse.io/*', '*://*.lever.co/*', '*://*.ashbyhq.com/*', '*://*.myworkdayjobs.com/*'],
  // Also inside frames on those hosts: company career sites embed the Greenhouse form in an iframe
  // (boards.greenhouse.io/embed/job_app). Frames on any other host never get this script.
  allFrames: true,
  runAt: 'document_idle',
  main() {
    // The popup may inject this file on demand; never register listeners twice.
    if (window.__careeragentContentLoaded) return;
    window.__careeragentContentLoaded = true;

    const getJob = () => extractJobDetails(window.location.href, document);
    // AI label mappings from the last autofill, so answers to those questions are learned under their key at submit.
    let labelKeys: Record<string, string> = {};

    // The dashboard is ours: no helper icons, panel or submit watch there, only the message listeners.
    const isDashboard = /(^|\.)careeragent\.fyi$/.test(location.hostname) || location.hostname === 'localhost';
    // In a frame, only an embedded application form gets the helpers (not the ATS's own widget frames).
    const helpers = !isDashboard && (window === window.top || !!document.querySelector('form'));
    try {
      if (helpers) {
        // The "Draft with AI" icons only where there is an application form (this script is also injected on demand into any page).
        const startInline = () => initInlineAIHelper(getJob).catch(() => {});
        if (looksLikeApplicationPage(document)) startInline();
        else {
          const obs = new MutationObserver(() => { if (looksLikeApplicationPage(document)) { obs.disconnect(); startInline(); } });
          obs.observe(document.documentElement, { childList: true, subtree: true });
          setTimeout(() => obs.disconnect(), 30_000);
        }
        // The answer bank learns what the user entered, read at submit before the page moves on.
        initSubmitWatch(
          getJob,
          (job) => {
            request<{ tracked: boolean }>({ type: 'APPLICATION_SUBMITTED', job })
              .then((r) => r.tracked && showToast(`${job.title} at ${job.company}`))
              .catch(() => {});
          },
          window,
          () => {
            const items = answersToLearn(document, labelKeys);
            if (items.length) request({ type: 'SAVE_ANSWERS', items }, 5000).catch(() => {});
          },
        );
        initPanel(getJob);
      }
    } catch (e) {
      console.warn('[CareerAgent] Failed to initialize page helpers:', e);
    }

    listen({
      PING: () => ({ message: 'PONG' }),
      EXTRACT_JOB_DETAILS: () => getJob(),
      AUTOFILL_APPLICATION: async ({ profile, answers, resume, labelKeys: keys, draftAI }) => {
        let job = null;
        try { job = getJob(); } catch {}
        labelKeys = { ...(keys ?? {}) };
        const res = await executeAutofill(profile, window.location.href, document, { answers, resume, job, labelKeys, ...(draftAI ? { draft: draftWithBackend } : {}) });
        Object.assign(labelKeys, res.learnedLabelKeys);
        return res;
      },
      MATCH_SKILLS: ({ skills }) => matchSkills(document, skills),
    });
  },
});
