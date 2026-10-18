/**
 * AI for the autofill and the inline helper. Safe to import from content scripts: every call is a message to the
 * background worker, which sends it to the backend the user connected (src/lib/backend.ts): the hosted API or their
 * own self-hosted CareerAgent. There are no AI vendor keys or calls in the extension.
 *
 * Errors reject with a BridgeError whose message is ready to show: AI_LIMIT, AI_PAUSED, AI_UNAVAILABLE (older server,
 * AI hidden), NOT_CONNECTED, UNAUTHENTICATED, UNREACHABLE, PROVIDER_ERROR.
 */
import { request } from './messages';

/**
 * Profile keys a mapping may name. Same list as the hosted API (career-agent-api src/saas/ai.ts PROFILE_KEYS) and the
 * self-host router (career-agent backend/routers/ai_extension.py CANONICAL_KEYS). Besides these a key can be
 * `saved:<slug>` (a reusable free-text answer), `unknown` or `eeo` (demographic/consent: the user answers it).
 */
export const CANONICAL_KEYS = [
  'firstName', 'lastName', 'fullName', 'email', 'phone', 'location', 'city', 'country', 'address', 'postalCode',
  'linkedinUrl', 'githubUrl', 'portfolioUrl', 'website', 'headline', 'summary', 'currentCompany', 'currentTitle',
  'totalYoe', 'relevantYoe', 'skills', 'workAuthorization', 'requiresSponsorship', 'willingToRelocate',
  'noticeDays', 'servingNotice', 'lastWorkingDay', 'availableFrom', 'currentCtcLpa', 'expectedCtcLpa',
  'expectedSalary', 'degree', 'institution', 'fieldOfStudy', 'gradYear', 'resume', 'coverLetter',
] as const;
export type CanonicalKey = (typeof CANONICAL_KEYS)[number] | `saved:${string}` | 'unknown' | 'eeo';
/** How the value is entered. */
export type FieldShape = 'text' | 'number' | 'yes_no' | 'date' | 'option' | 'file';

export interface FormField { label: string; type: string; options?: string[] }
export interface FieldMapping { label: string; key: CanonicalKey; shape?: FieldShape }
export interface DraftJob { title: string; company: string; excerpt: string }
export interface DraftResult { answer: string; grounded: boolean; notes: string }
/** A LinkedIn / Naukri posting the Queue button sends (career-agent /api/jobs/extension/batch shape plus its id). */
export interface BoardJob { id: string; url: string; title: string; company: string; page_title: string; description: string }

const MAX_FIELDS = 100;

export function mapLabelsWithAI(fields: FormField[]): Promise<FieldMapping[]> {
  const clean = fields.slice(0, MAX_FIELDS).map((f) => ({
    label: String(f.label ?? '').slice(0, 300),
    type: String(f.type ?? '').slice(0, 40),
    ...(f.options?.length ? { options: f.options.slice(0, 50).map((o) => String(o).slice(0, 120)) } : {}),
  }));
  return request<FieldMapping[]>({ type: 'AI_AUTOFILL_MAP', fields: clean }, 60_000);
}

/** `maxWords` is clamped to 10–150 by both backends. */
export function draftAnswer(question: string, job: DraftJob, opts: { maxWords?: number } = {}): Promise<DraftResult> {
  return request<DraftResult>(
    {
      type: 'AI_DRAFT_ANSWER',
      question: String(question ?? '').slice(0, 2000),
      job: { title: String(job?.title ?? '').slice(0, 200), company: String(job?.company ?? '').slice(0, 200), excerpt: String(job?.excerpt ?? '').slice(0, 1500) },
      ...(opts.maxWords ? { maxWords: opts.maxWords } : {}),
    },
    90_000
  );
}

/** Whether AI buttons should show: a backend is connected and it has not answered 404 for an AI route. */
export function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: 'none' | 'hosted' | 'selfhost' }> {
  return request({ type: 'AI_STATUS' }, 3000);
}
