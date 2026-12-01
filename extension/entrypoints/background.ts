import { defineBackground } from 'wxt/utils/define-background';
import {
  getApplications,
  getProfile,
  getSettings,
  saveSettings,
  getAnswers,
  saveAnswer,
  saveAnswers,
  getLabelKeys,
  saveLabelKeys,
  findSavedAnswer,
  getResume,
  getAccountResumeId,
  addApplication,
  migrateLegacyData,
  getModeConfig,
} from '../src/lib/storage';
import { TONES, type Tone } from '../src/lib/referral';
import { HOSTED_CONNECT_URL, draftNote, isConnected, freshConnection, autofillMap, answerForm, scorePage, aiStatus, queueJob, queueState, hostedResume, sendFieldReports } from '../src/lib/backend';
import { listen, request as _request, requestTab, formFrame, BridgeError } from '../src/lib/messages';
import { listenExternal, withKeepalive } from '../src/lib/bridge';
import { sendFunnel, companySignal } from '../src/lib/telemetry';
import type { AutofillResult } from '../src/types';
import { scanJob } from '../src/lib/jobscan';
import type { FieldReport } from '../src/lib/autofill/fieldreport';

void _request;

/** Autofills the active tab with profile, saved answers and resume. Used by the side panel and the keyboard shortcut. */
async function runAutofillOnActiveTab(): Promise<AutofillResult & { tracked?: boolean }> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new BridgeError('BAD_PAYLOAD', 'No active tab');
  // CareerAgent mode is for signed-in users: the resume, saved answers and AI all come from the account. With your own
  // server or key the details are in this browser, so autofill needs no sign-in (AI drafts need the server token or key).
  const mode = await getModeConfig();
  if (mode.mode === 'cloud' && !isConnected(await freshConnection())) throw new BridgeError('NOT_CONNECTED', 'Sign in to CareerAgent to use autofill. Open Settings and choose Sign in.');
  const [profile, answers, stored, settings, labelKeys, ai] = await Promise.all([getProfile(), getAnswers(), getResume(), getSettings(), getLabelKeys(), aiStatus().catch(() => null)]);
  // The resume saved in the extension, else the primary PDF of the signed-in account (so there is nothing to set up twice).
  const resume = stored ?? (await hostedResume(await getAccountResumeId()));
  const frame = await formFrame(tab.id);
  const res = await requestTab<AutofillResult>(tab.id, { type: 'AUTOFILL_APPLICATION', profile, answers, resume, labelKeys, draftAI: !!ai?.ai }, frame);
  if (!res) throw new BridgeError('PROVIDER_ERROR', 'This page did not respond. Reload it and try again.');
  if (!res.ok) throw new BridgeError(res.code, res.message);
  // Labels the AI mapping placed on this form, so the next form with the same question skips the AI call.
  if (res.data.learnedLabelKeys) await saveLabelKeys(res.data.learnedLabelKeys).catch(() => {});
  // Fields left empty, to the owner's table, unless the user turned "Help improve autofill" off (default on, disclosed in the privacy policy and Settings).
  if (settings.shareFieldReports !== false && res.data.fieldReports?.length) void sendFieldReports(res.data.fieldReports);

  let tracked = false;
  if (res.data.success && settings.autoTrackOnAutofill) {
    const found = tab.url ? await scanJob(tab.id, tab.url) : null; // every frame: the form may be an embedded iframe
    const job = found ? { ok: true as const, data: found } : null;
    if (job?.ok && job.data) {
      await addApplication({ title: job.data.title, company: job.data.company, location: job.data.location, url: job.data.url, atsProvider: job.data.atsType, status: 'APPLIED', followUpDays: settings.followUpDays });
      tracked = true;
    }
  }
  return { ...res.data, tracked };
}

export default defineBackground(() => {
  // The toolbar button opens the side panel, which stays put while the page scrolls.
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  // Badge: count of follow-ups due (respects the notifications setting)
  async function updateBadge() {
    try {
      const [apps, settings] = await Promise.all([getApplications(), getSettings()]);
      const now = new Date();
      const dueCount = settings.notificationsEnabled
        ? apps.filter((app) => {
            if (app.status === 'ARCHIVED' || app.status === 'OFFER') return false;
            if (!app.followUpDate || app.followedUp) return false;
            return new Date(app.followUpDate) <= now;
          }).length
        : 0;
      if (dueCount > 0) {
        chrome.action.setBadgeText({ text: dueCount.toString() });
        chrome.action.setBadgeBackgroundColor({ color: '#0c6e8c' });
      } else {
        chrome.action.setBadgeText({ text: '' });
      }
    } catch (e) {
      console.warn('[CareerAgent Background] Failed to update badge:', e);
    }
  }

  chrome.runtime.onInstalled.addListener(async () => {
    await migrateLegacyData();
    await updateBadge();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.careeragent_applications || changes.careeragent_settings)) updateBadge();
  });

  chrome.commands?.onCommand.addListener((command) => {
    if (command === 'autofill') runAutofillOnActiveTab().catch((e) => { console.warn('[CareerAgent] Shortcut autofill failed:', e); if (e instanceof BridgeError && e.code === 'NOT_CONNECTED') chrome.tabs.create({ url: HOSTED_CONNECT_URL }); });
  });

  // Messages from our own side panel and content scripts
  listen({
    // AI goes to the connected backend (src/lib/backend.ts).
    AI_AUTOFILL_MAP: ({ fields, platform }) => withKeepalive(autofillMap(Array.isArray(fields) ? fields.slice(0, 100) : [], typeof platform === 'string' ? platform : undefined)),
    AI_ANSWER_FORM: ({ questions, job }) => withKeepalive(answerForm(Array.isArray(questions) ? questions.slice(0, 80) : [], job)),
    AI_SCORE_PAGE: ({ page, check }) => withKeepalive(scorePage(page, !!check)),
    AI_STATUS: () => aiStatus(),
    AI_DRAFT_NOTE: async ({ kind, job, tone }) => {
      if (kind !== 'linkedin_note' && kind !== 'referral') throw new BridgeError('BAD_PAYLOAD', 'Unknown note type');
      if (!job?.title || !job?.company) throw new BridgeError('BAD_PAYLOAD', 'No job to write for');
      return { text: await withKeepalive(draftNote(kind, job, (TONES as readonly string[]).includes(tone as string) ? (tone as Tone) : undefined)) };
    },
    QUEUE_JOB: async ({ job }) => {
      if (!job?.url || !job.description) throw new BridgeError('BAD_PAYLOAD', 'No posting details on this page');
      return queueJob(job);
    },
    QUEUE_STATE: ({ url }) => queueState(String(url ?? '')),
    GET_SAVED_ANSWER: async ({ question }) => findSavedAnswer(await getAnswers(), String(question ?? '')),
    SAVE_ANSWER: async ({ question, answer }) => {
      await saveAnswer(String(question ?? ''), String(answer ?? ''));
      return { saved: true };
    },
    // What the user entered on a form, read at submit by the content script (answer bank).
    SAVE_ANSWERS: async ({ items }) => {
      const clean = (Array.isArray(items) ? items : [])
        .slice(0, 100)
        .filter((i) => i && typeof i.question === 'string' && typeof i.answer === 'string')
        .map((i) => ({ question: i.question, answer: i.answer, key: typeof i.key === 'string' ? i.key : null }));
      await saveAnswers(clean);
      return { saved: clean.length };
    },
    APPLICATION_SUBMITTED: async ({ job }) => {
      await sendFunnel(job, 'APPLIED');
      const settings = await getSettings();
      if (!settings.autoTrackOnSubmit || !job?.title) return { tracked: false };
      await addApplication({ title: job.title, company: job.company, location: job.location, url: job.url, atsProvider: job.atsType, status: 'APPLIED', followUpDays: settings.followUpDays });
      return { tracked: true };
    },
    COMPANY_SIGNAL: async ({ company }) => companySignal(String(company ?? '')),
    SAVE_JOB: async ({ job }) => {
      if (!job?.title) throw new BridgeError('BAD_PAYLOAD', 'No posting details on this page');
      await sendFunnel(job, 'SAVED');
      const settings = await getSettings();
      await addApplication({ title: job.title, company: job.company, location: job.location, url: job.url, atsProvider: job.atsType, status: 'SAVED', followUpDays: settings.followUpDays });
      return { saved: true };
    },
    GET_UPLOAD_RESUME: async () => {
      const r = await getResume();
      return r ? { name: r.name } : null;
    },
    RUN_AUTOFILL_ON_ACTIVE_TAB: () => runAutofillOnActiveTab(),
    // The side panel's one-time "Help improve autofill?" answer: yes sends the reports of the autofill just run.
    SEND_FIELD_REPORTS: async ({ reports, enable }) => {
      // enable=false is the side panel's "Turn off".
      if (typeof enable === 'boolean') await saveSettings({ ...(await getSettings()), shareFieldReports: enable });
      return enable === false ? { sent: 0 } : sendFieldReports(Array.isArray(reports) ? (reports as FieldReport[]) : []);
    },
  });

  // Messages from careeragent.fyi (externally_connectable; origin-checked, rate-limited)
  listenExternal();

  updateBadge();
});
