import { ApiError, saas, type AiJob, type AiProfile, type AiDraftKind, type ImportedProfile } from './client';
import { setCreditsLeft } from '../../context/AuthContext';
import type { CandidateProfile } from '../../types/profile';
import type { JobEvaluation } from '../evaluations';

/**
 * The server AI path (contract 6.1). Every call goes through `meter()`, which keeps the
 * credit meter in step with the response and turns the API's gate statuses into an
 * AiGateError the pages answer with <UpgradeDialog> instead of a red error box.
 *
 * Extension AI (BYOK) stays in the pages as the alternative branch; see flags.ts.
 */
export type AiGateReason = 'signin' | 'upgrade' | 'credits';

export class AiGateError extends Error {
  reason: AiGateReason;
  constructor(reason: AiGateReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

async function meter<T extends { creditsLeft: number }>(call: () => Promise<T>): Promise<T> {
  try {
    const out = await call();
    setCreditsLeft(out.creditsLeft);
    return out;
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 401) throw new AiGateError('signin', 'Sign in to use AI features.');
      if (e.status === 403) throw new AiGateError('upgrade', e.message);
      if (e.status === 402) {
        setCreditsLeft(0);
        throw new AiGateError('credits', e.message);
      }
    }
    throw e;
  }
}

/** Drops the fields the AI routes must not see (see AiProfile). */
export const forPrompt = ({ resumeText: _t, resumeFileName: _f, gender: _g, veteranStatus: _v, disabilityStatus: _d, updatedAt: _u, currentCtcFixedLpa: _cf, currentCtcVariableLpa: _cv, expectedCtcLpa: _ce, ...profile }: CandidateProfile): AiProfile => profile;

/** The server scores 0–100; evaluations are stored on the extension's 0–5 (screens show 0–100, see score100). */
const toFive = (r: JobEvaluation): JobEvaluation => ({ ...r, score: r.score / 20 });

/** Up to 20 jobs, 1 credit per result returned. Jobs the model could not score come back missing. */
export async function evaluateJobs(jobs: AiJob[], profile: CandidateProfile): Promise<{ results: JobEvaluation[]; creditsLeft: number }> {
  const out = await meter(() => saas().evaluate({ jobs, profile: forPrompt(profile) }));
  return { ...out, results: out.results.map(toFive) };
}

/** One cover letter, cold email or application answer. 1 credit. */
export const draftWithAi = (input: { kind: AiDraftKind; job: { title: string; company: string; description?: string }; profile: CandidateProfile; question?: string }) =>
  meter(() => saas().draft({ ...input, profile: forPrompt(input.profile) }));

/** Profile fields from resume text extracted in this browser. 1 credit. */
export const importResumeText = (resumeText: string): Promise<{ profile: ImportedProfile; creditsLeft: number }> =>
  meter(() => saas().resumeImport({ resumeText }));

/** What a page shows when an AI call fails: the message, and whether to open the upgrade dialog. */
export function aiError(e: unknown): { message: string; upgrade: boolean } {
  if (e instanceof AiGateError) return { message: e.message, upgrade: e.reason !== 'signin' };
  return { message: e instanceof Error ? e.message : String(e), upgrade: false };
}
