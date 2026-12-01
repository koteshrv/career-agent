import type { CandidateProfile, JobDetails, SavedAnswer, StoredResume, CompanySignal } from '../types';
import type { FormField, FormQuestion, DraftJob, PageToScore, BoardJob } from './ai-client';

/** Every message exchanged between popup, content scripts and the background worker. */
export type Msg =
  | { type: 'PING' }
  | { type: 'EXTRACT_JOB_DETAILS' }
  | { type: 'AUTOFILL_APPLICATION'; profile: CandidateProfile; answers?: Record<string, SavedAnswer>; resume?: StoredResume | null; labelKeys?: Record<string, string>; draftAI?: boolean }
  | { type: 'MATCH_SKILLS'; skills: string[] }
  | { type: 'AI_AUTOFILL_MAP'; fields: FormField[]; platform?: string }
  | { type: 'AI_ANSWER_FORM'; questions: FormQuestion[]; job: DraftJob }
  | { type: 'AI_SCORE_PAGE'; page: PageToScore; check: boolean }
  | { type: 'AI_STATUS' }
  | { type: 'AI_DRAFT_NOTE'; kind: 'linkedin_note' | 'referral'; job: { title: string; company: string; description?: string }; tone?: string }
  | { type: 'FILL_NOTE'; text: string }
  | { type: 'QUEUE_JOB'; job: BoardJob }
  | { type: 'QUEUE_STATE'; url: string }
  | { type: 'GET_SAVED_ANSWER'; question: string }
  | { type: 'SAVE_ANSWER'; question: string; answer: string }
  | { type: 'SAVE_ANSWERS'; items: Array<{ question: string; answer: string; key?: string | null }> }
  | { type: 'APPLICATION_SUBMITTED'; job: JobDetails }
  | { type: 'COMPANY_SIGNAL'; company: string }
  | { type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }
  | { type: 'SEND_FIELD_REPORTS'; reports: unknown[]; enable?: boolean }
  | { type: 'SAVE_JOB'; job: JobDetails }
  | { type: 'GET_UPLOAD_RESUME' };

export type CompanySignalResult = CompanySignal | null;

export type ErrCode =
  | 'NOT_CONNECTED'
  | 'UNAUTHENTICATED'
  | 'UNREACHABLE'
  | 'AI_LIMIT'
  | 'AI_PAUSED'
  | 'AI_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'BAD_PAYLOAD'
  | 'UNKNOWN_ACTION'
  | 'RATE_LIMITED'
  | 'TIMEOUT' | 'NOT_SUPPORTED' | 'NO_PROFILE';

export type Res<T> = { ok: true; data: T } | { ok: false; code: ErrCode; message: string };

export class BridgeError extends Error {
  constructor(public code: ErrCode, message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

export function toErrorRes(e: unknown): Res<never> {
  return {
    ok: false,
    code: e instanceof BridgeError ? e.code : 'PROVIDER_ERROR',
    message: e instanceof Error ? e.message : String(e),
  };
}

type Handlers = {
  [K in Msg['type']]?: (
    msg: Extract<Msg, { type: K }>,
    sender: chrome.runtime.MessageSender
  ) => unknown | Promise<unknown>;
};

/** Registers typed handlers on chrome.runtime.onMessage. Unhandled types are ignored (return false). */
export function listen(handlers: Handlers): void {
  chrome.runtime.onMessage.addListener((msg: Msg, sender, sendResponse) => {
    const handler = handlers[msg?.type] as
      | ((m: Msg, s: chrome.runtime.MessageSender) => unknown)
      | undefined;
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(msg, sender))
      .then(
        (data) => sendResponse({ ok: true, data } satisfies Res<unknown>),
        (e) => sendResponse(toErrorRes(e))
      );
    return true; // async response
  });
}

/** Sends a message to the background worker and unwraps the Res envelope. */
export function request<T>(msg: Msg, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new BridgeError('TIMEOUT', 'The extension did not respond in time.')),
      timeoutMs
    );
    chrome.runtime.sendMessage(msg, (res: Res<T> | undefined) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        return reject(new BridgeError('TIMEOUT', chrome.runtime.lastError.message ?? 'No response'));
      }
      if (res?.ok) resolve(res.data);
      else reject(new BridgeError(res?.code ?? 'UNKNOWN_ACTION', res?.message ?? 'Unknown error'));
    });
  });
}

/**
 * Sends a message to a tab's content script (one frame when `frameId` is given), injecting it first if the page has none
 * (activeTab; into every frame the grant covers, so an application form inside an iframe is reached too).
 */
export function requestTab<T>(tabId: number, msg: Msg, frameId?: number): Promise<Res<T> | null> {
  const send = () =>
    new Promise<Res<T> | null>((resolve) => {
      const done = (res: Res<T>) => resolve(chrome.runtime.lastError ? null : res ?? null);
      if (frameId === undefined) chrome.tabs.sendMessage(tabId, msg, done);
      else chrome.tabs.sendMessage(tabId, msg, { frameId }, done);
    });
  return send().then(async (res) => {
    if (res) return res;
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content-scripts/content.js'] });
      await new Promise((r) => setTimeout(r, 150));
      return await send();
    } catch {
      return null;
    }
  });
}

/**
 * The frame of the tab that holds the application form: the one with the most form controls, shadow roots included
 * (iCIMS and Greenhouse embed the form in an iframe on the company's page). undefined: no frame has any, or the
 * browser did not allow looking; the caller then talks to the top frame.
 */
export async function formFrame(tabId: number): Promise<number | undefined> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const count = (root: ParentNode): number => {
          let n = root.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select').length;
          for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) n += count(el.shadowRoot);
          return n;
        };
        return count(document);
      },
    });
    const best = results.filter((r) => typeof r.result === 'number').sort((a, b) => (b.result as number) - (a.result as number))[0];
    return best && (best.result as number) > 0 ? best.frameId : undefined;
  } catch {
    return undefined;
  }
}
