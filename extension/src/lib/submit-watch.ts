import type { JobDetails } from '../types';

/**
 * Marks an application as submitted only when the ATS confirms it. A submit (or a "Submit application" click) inside
 * an application form arms the watch; it fires once the page shows a confirmation, by URL (…/thanks, …/confirmation)
 * or by text ("Thank you for applying", "Application submitted"), within a minute. Clicking a job page's "Apply"
 * button, or a submit that fails validation, never counts. The armed job is kept in sessionStorage so a full-page
 * POST → /thanks redirect (Lever) is still recognised by the next page's content script.
 */
const KEY = 'careeragent_pending_submit';
const WINDOW_MS = 60_000;
const CONFIRM_URL = /\/(thanks|thank-you|thankyou|confirmation|confirm|submitted|success|application-submitted)(\/|$|\?|#)|[?&](submitted|success)=(1|true)/i;
const CONFIRM_TEXT = /thank(s| you) for (applying|your application|submitting)|application (has been |was )?(received|submitted|sent)|we('ve| have) received your application|successfully (submitted|applied)|your application is (complete|in)/i;
const SUBMIT_TEXT = /^(submit( (your )?application)?|send application|complete application|apply|apply now|submit and apply)$/i;
// Outside a <form> (Workday) only explicit submit wording arms the watch: "Apply" there opens the form.
const SUBMIT_TEXT_NO_FORM = /^(submit( (your )?application)?|send application|complete application)$/i;

export const looksLikeApplication = (form: HTMLFormElement | null) => !!form?.querySelector('input[type="email"], input[type="file"], textarea');

type Pending = { job: JobDetails; at: number; url: string; textBefore: boolean };

const bodyText = (doc: Document) => ((doc.body as HTMLElement | null)?.innerText ?? doc.body?.textContent ?? '').slice(0, 200_000);

/** True once the page confirms the armed submission (new confirmation text, or a confirmation URL we navigated to). */
export function isConfirmed(p: Pending, href: string, text: string): boolean {
  const moved = href !== p.url;
  if (moved && CONFIRM_URL.test(href)) return true;
  return CONFIRM_TEXT.test(text) && (moved || !p.textBefore);
}

/**
 * `onAttempt` runs on every submit attempt inside an application form, before the page can navigate away: the answer
 * bank reads what the user entered there.
 */
export function initSubmitWatch(getJob: () => JobDetails | null, onConfirmed: (job: JobDetails) => void, win: Window = window, onAttempt?: () => void): void {
  const doc = win.document;
  let timer: ReturnType<typeof setInterval> | null = null;

  const read = (): Pending | null => {
    try {
      const p = JSON.parse(win.sessionStorage.getItem(KEY) || 'null') as Pending | null;
      return p && Date.now() - p.at < WINDOW_MS ? p : null;
    } catch {
      return null;
    }
  };
  const clear = () => {
    try { win.sessionStorage.removeItem(KEY); } catch {}
    if (timer) clearInterval(timer);
    timer = null;
  };
  const check = () => {
    const p = read();
    if (!p) return clear();
    if (isConfirmed(p, win.location.href, bodyText(doc))) {
      clear();
      onConfirmed(p.job);
    }
  };
  const watch = () => {
    if (!timer) timer = setInterval(check, 1000);
  };
  const arm = () => {
    try { onAttempt?.(); } catch {}
    const job = getJob();
    if (!job) return;
    const p: Pending = { job, at: Date.now(), url: win.location.href, textBefore: CONFIRM_TEXT.test(bodyText(doc)) };
    try { win.sessionStorage.setItem(KEY, JSON.stringify(p)); } catch {}
    watch();
  };

  doc.addEventListener('submit', (e) => { if (looksLikeApplication(e.target as HTMLFormElement)) arm(); }, true);
  doc.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest?.('button, input[type="submit"], a[role="button"]');
      if (!btn) return;
      const text = (btn.textContent || (btn as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim();
      const form = btn.closest('form');
      if (form ? looksLikeApplication(form) && SUBMIT_TEXT.test(text) : SUBMIT_TEXT_NO_FORM.test(text)) arm();
    },
    true
  );

  // A submission armed on the previous page (full-page POST, then a redirect to the thank-you page).
  if (read()) {
    check();
    if (read()) watch();
  }
}
