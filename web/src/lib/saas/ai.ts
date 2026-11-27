import { ApiError, saas, type AiJob, type AiProfile, type AiDraftKind, type DraftOptions, type ImportedProfile, type ResumeChatInput } from './client';
import { mutate } from 'swr';
import { currentPlan, setCreditsLeft } from '../../context/AuthContext';
import { limitInfo, type Allowance } from './limits';
import { BETA_FREE } from '../beta';
import type { CandidateProfile } from '../../types/profile';
import type { TailoredResume } from '../tailoredResume';
import type { JobEvaluation } from '../evaluations';

/**
 * The server AI path (contract 6.1). Every call goes through `meter()`, which keeps the
 * allowance meter in step with the response and turns the API's gate statuses into an
 * AiGateError the pages answer with <UpgradeDialog> instead of a red error box.
 */
export type AiGateReason = 'signin' | 'upgrade' | 'credits' | 'limit' | 'paused';

export class AiGateError extends Error {
  reason: AiGateReason;
  constructor(reason: AiGateReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Why the last upgrade prompt opened (which allowance ran out, when it resets), for <UpgradeDialog>: the pages open
 * it from aiError() without passing a message. ponytail: module state, one dialog at a time.
 */
let upgradeReason = '';
export const lastUpgradeReason = () => upgradeReason;
export const clearUpgradeReason = () => { upgradeReason = ''; };

async function meter<T extends { creditsLeft: number }>(feature: Allowance, call: () => Promise<T>): Promise<T> {
  try {
    const out = await call();
    setCreditsLeft(out.creditsLeft, feature);
    void mutate('v1/ai/usage'); // the usage meter, when one is on screen
    return out;
  } catch (e) {
    throw gateError(e, feature);
  }
}

/** The API's gate statuses as an AiGateError; anything else as it was. */
function gateError(e: unknown, feature: Allowance): unknown {
  if (!(e instanceof ApiError)) return e;
  if (e.status === 401) return new AiGateError('signin', 'Sign in to use AI features.');
  if (e.status === 403) return new AiGateError('upgrade', e.message);
  if (e.status === 402) {
    // out_of_credits carries what is left of the pool (a tailored resume can need more than is left); an older
    // API's allowance_exhausted names the feature that ran out.
    const info = limitInfo(402, e.body, BETA_FREE ? 'beta' : currentPlan());
    setCreditsLeft(typeof e.body.left === 'number' ? e.body.left : 0, (e.body.feature as Allowance | undefined) ?? feature);
    if (info && !info.upgrade) return new AiGateError('limit', info.message);
    upgradeReason = info?.message ?? '';
    return new AiGateError('credits', info?.message ?? e.message);
  }
  // 429 ai_limit (daily or monthly cap, with resets_at) and 503 ai_paused: a plain message, no upgrade dialog.
  const limit = limitInfo(e.status, e.body, BETA_FREE ? 'beta' : undefined);
  return limit ? new AiGateError(limit.kind === 'ai_paused' ? 'paused' : 'limit', limit.message) : e;
}

/** Drops the fields the AI routes must not see (see AiProfile). */
export const forPrompt = ({ resumeText: _t, resumeFileName: _f, gender: _g, veteranStatus: _v, disabilityStatus: _d, updatedAt: _u, currentCtcFixedLpa: _cf, currentCtcVariableLpa: _cv, expectedCtcLpa: _ce, ...profile }: CandidateProfile): AiProfile => profile;

/** The server scores 0–100; evaluations are stored on the extension's 0–5 (screens show 0–100, see score100). */
const toFive = (r: JobEvaluation): JobEvaluation => ({ ...r, score: r.score / 20 });

/** Up to 20 jobs, 0.5 credit per result (evaluate_bulk 2 per call). Jobs the model could not score come back missing. */
export async function evaluateJobs(jobs: AiJob[], profile: CandidateProfile): Promise<{ results: JobEvaluation[]; creditsLeft: number }> {
  const out = await meter('evaluate', () => saas().evaluate({ jobs, profile: { ...forPrompt(profile), expectedCtcLpa: profile.expectedCtcLpa } }));
  return { ...out, results: out.results.map(toFive) };
}

/** One cover letter, cold email or application answer. 0.5 credit (an answer 0.25). */
export const draftWithAi = (input: { kind: AiDraftKind; job: { title: string; company: string; description?: string }; profile: CandidateProfile; question?: string } & DraftOptions) =>
  meter('draft', () => saas().draft({ ...input, profile: forPrompt(input.profile) }));

/**
 * A tailored copy of a base resume: a stored one (`resumeId`), the user's LaTeX (`tex`), a structured `base`, or the
 * profile. The profile goes along as extra facts the grounding check accepts. 3 credits, chat edits on the draft included.
 */
export const tailorResume = (input: { job: { title: string; company: string; description: string }; job_id?: string; profile: CandidateProfile; resumeId?: string; base?: TailoredResume; tex?: string } & DraftOptions, onStage?: (message: string) => void) => {
  const { resumeId, profile, ...rest } = input;
  return meter('draft', () => saas().tailor({ ...rest, profile: forPrompt(profile), resume_id: resumeId }, onStage));
};

/**
 * One chat turn on a tailored draft. Free, so nothing is metered; the caps (429 ai_limit, 503 ai_paused) still read as
 * AiGateError. 403 draft_token_invalid and 429 chat_limit stay ApiError: the page offers to tailor again.
 */
export async function resumeChat(input: Omit<ResumeChatInput, 'profile'> & { profile?: CandidateProfile }, onStage?: (message: string) => void) {
  try {
    return await saas().resumeChat({ ...input, profile: input.profile && forPrompt(input.profile) }, onStage);
  } catch (e) {
    throw e instanceof ApiError && (e.code === 'draft_token_invalid' || e.code === 'chat_limit') ? e : gateError(e, 'draft');
  }
}

/** Requirement-to-evidence table, ATS keyword match and gap summary for a job against a resume. 0.5 credit. */
export const matchEvidence = (input: { job: { title: string; company: string; description: string }; profile: CandidateProfile; resumeId?: string; base?: TailoredResume }) =>
  meter('evaluate', () => saas().matchEvidence({ job: input.job, profile: forPrompt(input.profile), resume_id: input.resumeId, base: input.base }));

/** Profile fields from resume text extracted in this browser. 0.5 credit. */
export const importResumeText = (resumeText: string): Promise<{ profile: ImportedProfile; creditsLeft: number }> =>
  meter('resume_import', async () => {
    try {
      return await saas().resumeImport({ resumeText });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 502)) throw e; // the model failed upstream (credits refunded): once more, quietly
      await new Promise((r) => setTimeout(r, 2000));
      return saas().resumeImport({ resumeText });
    }
  });

/** The sections of a stored resume, read from its text (or its PDF, on the server). 0.5 credit; free when already read. */
export const structureResumeOnServer = (id: string) => meter('resume_import', () => saas().structureResume(id));

/** What a page shows when an AI call fails: the message, and whether to open the upgrade dialog. */
export function aiError(e: unknown): { message: string; upgrade: boolean } {
  if (e instanceof AiGateError) return { message: e.message, upgrade: e.reason === 'upgrade' || e.reason === 'credits' };
  return { message: e instanceof Error ? e.message : String(e), upgrade: false };
}
