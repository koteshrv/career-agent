import { defineContentScript } from 'wxt/utils/define-content-script';
import { findAnchor, jobKey, readBoardJob, siteFor } from '../src/lib/jobboards';
import { request } from '../src/lib/messages';

/**
 * A Queue button on the LinkedIn / Naukri job page the user is viewing. It reads only that page when clicked: nothing
 * is clicked, paged, scrolled or fetched on the user's behalf, and no logged-in session is automated.
 */
export default defineContentScript({
  matches: ['https://www.linkedin.com/jobs/*', 'https://www.naukri.com/job-listings-*'],
  runAt: 'document_idle',
  main() {
    const site = siteFor(location.hostname);

    function toast(message: string, error = false) {
      const t = document.createElement('div');
      t.textContent = message;
      t.style.cssText = `position:fixed;bottom:24px;left:24px;z-index:2147483647;max-width:360px;background:#161a20;color:#e6e9ee;padding:12px 16px;border-radius:10px;box-shadow:0 12px 32px -8px rgba(15,20,25,.4);font:500 13px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border-left:4px solid ${error ? '#ef4444' : '#10b981'};`;
      document.body.appendChild(t);
      setTimeout(() => t.remove(), 4500);
    }

    async function refresh(btn: HTMLButtonElement) {
      const key = jobKey(location.href);
      if (!key) return;
      const s = await request<{ done: boolean }>({ type: 'QUEUE_STATE', url: key.url }, 3000).catch(() => null);
      const label = s?.done ? 'Saved' : 'Save to CareerAgent';
      if (btn.textContent !== label) btn.textContent = label;
      btn.dataset.done = String(!!s?.done);
      if (site.name === 'linkedin') btn.style.backgroundColor = s?.done ? '#057642' : '#0a66c2';
    }

    async function onClick(e: Event) {
      e.preventDefault();
      e.stopPropagation();
      const btn = e.currentTarget as HTMLButtonElement;
      if (btn.dataset.done === 'true') return toast('Already in your CareerAgent pipeline.');
      const job = readBoardJob(location.href, document);
      if (!job) return toast(jobKey(location.href) ? "Couldn't find the job description yet. Scroll to it and try again." : "Couldn't find a job id on this page.", true);
      btn.disabled = true;
      try {
        await request({ type: 'QUEUE_JOB', job }, 20_000);
        toast('Saved to your CareerAgent pipeline.');
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not save this job.', true);
      } finally {
        btn.disabled = false;
        refresh(btn);
      }
    }

    function inject() {
      let btn = document.querySelector<HTMLButtonElement>('.ca-queue-btn');
      if (!btn && jobKey(location.href)) {
        const native = findAnchor(document, site);
        btn = document.createElement('button');
        btn.type = 'button';
        btn.addEventListener('click', onClick);
        if (site.name === 'naukri' && native?.parentElement) {
          // Naukri's own button classes so it matches; undo its fixed width.
          btn.className = `${native.className} ca-queue-btn`;
          btn.style.cssText = 'width:auto;min-width:max-content;white-space:nowrap;margin-left:12px;';
          native.parentElement.appendChild(btn);
        } else if (!native?.parentElement) {
          // LinkedIn changed its layout: float the button so it is always there.
          btn.className = 'ca-queue-btn';
          btn.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483646;border:none;background:#0a66c2;border-radius:16px;height:36px;padding:0 18px;color:#fff;font:600 14px system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 20px -6px rgba(0,0,0,.4);';
          document.body.appendChild(btn);
        } else {
          btn.className = 'ca-queue-btn';
          btn.style.cssText = 'border:none;border-radius:16px;height:32px;padding:0 16px;margin-left:8px;color:#fff;font:600 14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;';
          (native.parentElement.parentElement || native.parentElement).appendChild(btn);
        }
      }
      if (btn) refresh(btn);
    }

    // Both sites are SPAs: re-check (debounced) when the page re-renders or the pipeline changes.
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        inject();
      }, 300);
    }).observe(document.body, { childList: true, subtree: true });
    chrome.storage.onChanged.addListener(() => {
      const btn = document.querySelector<HTMLButtonElement>('.ca-queue-btn');
      if (btn) refresh(btn);
    });
    inject();
  },
});
