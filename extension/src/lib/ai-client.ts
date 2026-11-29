/**
 * AI for the autofill and the inline helper. Safe to import from content scripts: every call is a message to the
 * background worker, which sends it where the active mode says (src/lib/mode.ts, src/lib/backend.ts): the CareerAgent
 * API, the user's local server, or the user's own AI provider.
 *
 * Errors reject with a BridgeError whose message is ready to show: AI_LIMIT, AI_PAUSED, AI_UNAVAILABLE (404,
 * AI hidden), NOT_CONNECTED, UNAUTHENTICATED, UNREACHABLE, PROVIDER_ERROR, NOT_SUPPORTED (this mode has no such feature).
 */
import { request } from './messages';

/**
 * Profile keys a mapping may name. Same list as the hosted API (career-agent-api src/saas/ai.ts PROFILE_KEYS). Besides
 * these a key can be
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
/** A LinkedIn / Naukri posting the Queue button saves to the pipeline. */
export interface BoardJob { id: string; url: string; title: string; company: string; page_title: string; description: string }

const MAX_FIELDS = 100;

/** AI requests this page context has sent; one autofill reads the difference. Each is 0.25 credit on the account (a label-cache hit on the server is free, so this is an upper bound). */
let sent = 0;
export const aiRequestsSent = () => sent;
/** Only a request the server answered counts: a failed one is refunded there and must not show as used. */
const counted = <T>(r: T): T => { sent++; return r; };

export function mapLabelsWithAI(fields: FormField[], platform?: string): Promise<FieldMapping[]> {
  const clean = fields.slice(0, MAX_FIELDS).map((f) => ({
    label: String(f.label ?? '').slice(0, 300),
    type: String(f.type ?? '').slice(0, 40),
    ...(f.options?.length ? { options: f.options.slice(0, 50).map((o) => String(o).slice(0, 120)) } : {}),
  }));
  return request<FieldMapping[]>({ type: 'AI_AUTOFILL_MAP', fields: clean, ...(platform ? { platform: String(platform).slice(0, 32) } : {}) }, 60_000).then(counted);
}

export interface FormQuestion { n: number; q: string; options?: string[] }
export interface FormAnswer { n: number; a: string }

/** The whole form's open questions in one request (one 0.25 credit). */
export function answerForm(questions: FormQuestion[], job: DraftJob): Promise<FormAnswer[]> {
  return request<FormAnswer[]>(
    {
      type: 'AI_ANSWER_FORM',
      questions: questions.slice(0, 80),
      job: { title: String(job?.title ?? '').slice(0, 200), company: String(job?.company ?? '').slice(0, 200), excerpt: String(job?.excerpt ?? '').slice(0, 3000) },
    },
    90_000
  ).then(counted);
}

/** The posting on the page, as read from it. */
export interface PageToScore { url: string; title: string; company: string; location?: string; description: string }
export interface PageScore {
  found: boolean; cached?: boolean; credits: number;
  result?: { score: number; verdict: 'PASS' | 'MARGINAL' | 'FAIL'; reason: string; matches: string[]; gaps: string[] };
}

/** `check`: look up a score the account already holds (free). Otherwise one evaluation of this page (0.5 credit). */
export function scorePage(page: PageToScore, check: boolean): Promise<PageScore> {
  return request<PageScore>(
    { type: 'AI_SCORE_PAGE', check, page: { ...page, url: page.url.slice(0, 2000), title: page.title.slice(0, 300), company: page.company.slice(0, 200), description: page.description.slice(0, 12000) } },
    check ? 15_000 : 90_000
  );
}

/** Where AI requests go: the CareerAgent account ('hosted'; 'none' when signed out), the user's server ('local') or their own provider ('byok'). */
export type AiMode = 'none' | 'hosted' | 'local' | 'byok';

/** Whether AI buttons should show: signed in and the API has not answered 404 for an AI route. */
export function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: AiMode }> {
  return request({ type: 'AI_STATUS' }, 3000);
}

