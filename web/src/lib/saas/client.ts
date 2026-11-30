import { API_BASE_URL, type Job } from '../api';
import { signupAttribution } from '../attribution';
import type { CandidateProfile } from '../../types/profile';
import type { JobEvaluation } from '../evaluations';
import type { OpenTo } from '../jobQuery';
import type { BillingInterval, CreditWeights, Currency, PaidPlan, PlanId, Pricing, Session } from './types';
import type { CataloguePlan } from './plans';
import type { TailoredResume, TailorEdit } from '../tailoredResume';
import type { TrackedApplication } from '../../types/tracker';
import type { SavedDraft } from '../drafts';
import type { AlertState } from '../alerts';
import { SELFHOST } from '../mode';
import type { SearchDefaults } from '../jobQuery';
import { candidateParams, type Estimate, type ForYouFilters } from '../matchEstimate';
import type { RankAllProgress, RankAllStatus } from '../rankAll';
export type { RankAllProgress, RankAllStatus };

/**
 * Talks to the account endpoints described in docs/SAAS_API_CONTRACT.md.
 * Auth is an httpOnly session cookie set by the API, so requests send
 * credentials and nothing secret is ever stored in the browser.
 *
 * VITE_SAAS_MOCK=1 swaps in an in-browser mock (src/lib/saas/mock.ts) so every
 * screen can be built and reviewed before the server side exists.
 */
export interface MyInviteLink {
  code: string; url: string; invited: number; joined: number; credits_earned: number;
  invitee_credits: number; inviter_credits: number; cap_credits: number;
}
export interface SaasClient {
  getSession(): Promise<Session | null>;
  signInWithEmail(email: string): Promise<{ sent: true }>;           // magic link / OTP
  verifyEmailCode(email: string, code: string): Promise<Session>;
  oauthUrl(provider: 'google' | 'github', returnTo: string): string;
  signOut(): Promise<void>;
  /** Public. An older API answers 404: callers then offer monthly only (see offeredPrices). */
  /** `credits`: each plan's AI credits a month and `weights` what a call spends (absent on an older API). */
  listPlans(): Promise<{ plans: CataloguePlan[]; free_credits?: number; credits?: Partial<Record<PlanId, number>>; weights?: CreditWeights }>;
  /** Public. The Pro pass price, the early-joiner counter and what each AI action costs. */
  getPricing(): Promise<Pricing>;
  /** A 7-day bearer for the extension (cae_…). An API without it answers 404; the page says connecting is coming soon. */
  extensionToken(): Promise<ExtensionToken>;
  /** `plan` defaults to Pro on the API. `mode: 'once'`: one period, no auto-renew (a Razorpay order). A Basic account checking out Pro is the upgrade. */
  createCheckout(input: CheckoutInput): Promise<CheckoutOrder>;
  /** Basic to Pro now (as checkout), or Pro to Basic at renewal (a Basic subscription starting when Pro ends: `startsAt`). 404 on an older API. */
  changePlan(input: CheckoutInput): Promise<CheckoutOrder>;
  confirmCheckout(input: { orderId: string; paymentId: string; signature: string }): Promise<Session>;
  cancelSubscription(): Promise<Session>;
  listInvoices(): Promise<Invoice[]>;
  /** DELETE /v1/account; the API wants the account's own email as the confirmation. */
  deleteAccount(confirm: string): Promise<void>;
  // AI (contract 6.1). 403 = the plan has no AI, 402 = out of credits (an older API: allowance used up), 502 = model failed (refunded).
  // creditsLeft: AI credits left this month (an older API: what is left of that feature's allowance).
  evaluate(input: { jobs: AiJob[]; profile: AiProfile & { expectedCtcLpa?: number | null } }): Promise<{ results: JobEvaluation[]; creditsLeft: number }>;
  draft(input: AiDraftInput): Promise<{ kind: AiDraftKind; text: string; creditsLeft: number }>;
  resumeImport(input: { resumeText: string }): Promise<{ profile: ImportedProfile; creditsLeft: number }>;
  /** Reads a stored resume (its text, or its PDF on the server) into the sections tailoring needs. 422 unreadable for a scan; 404 without a code on an older API. */
  structureResume(resumeId: string): Promise<{ resume_id: string; has_data: boolean; creditsLeft: number }>;
  /** One application question, answered from the account's stored profile and primary resume. Counts against the AI answers allowance on APIs that have one. */
  draftAnswer(input: { question: string; job: { title: string; company: string; excerpt?: string } }): Promise<DraftAnswer>;
  /**
   * 3 credits. A tailored copy of a base resume, which is never changed: `resume_id` (a stored one), `tex`, `base`, or
   * the profile. An API without it answers 404 with no code; the Drafts page then says tailoring is coming soon.
   */
  tailor(input: TailorInput, onStage?: (message: string) => void): Promise<TailorResult>;
  /**
   * Free (the tailor paid for it). One chat turn on a tailored draft: the draft as it now stands in, the edited draft out.
   * 403 draft_token_invalid (expired, other job or user) and 429 chat_limit (turns used up): tailor again.
   */
  /** Streams progress (`onStage`) like tailor; an older API answers with one JSON body. */
  resumeChat(input: ResumeChatInput, onStage?: (message: string) => void): Promise<ResumeChatResult>;
  /** 0.5 credit (the evaluate price). Requirement-to-evidence table, ATS keyword match and gap summary for a job against a resume. An API without it answers 404 with no code. */
  matchEvidence(input: MatchEvidenceInput): Promise<MatchEvidenceResult>;
  /** Not metered. The PDF of a resume (or its .tex with format 'tex'); 404 on an API without it. */
  renderResume(resume: TailoredResume, format?: 'pdf' | 'tex'): Promise<Blob>;
  /** Not metered. The PDF of the user's own LaTeX, compiled in the API's sandbox; 400 invalid_latex, 422 latex_error. */
  renderLatex(tex: string): Promise<Blob>;
  // Server-side profile and matches (career-agent-api autopilot).
  getProfile(): Promise<{ profile: ServerProfile | null }>;
  putProfile(profile: ServerProfile): Promise<{ profile: ServerProfile }>;
  listMatches(input: { limit?: number; before?: string }): Promise<{ matches: ServerMatch[] }>;
  /** Jobs ranked by embedding similarity to the profile (best first, no paging). mode 'keyword': the profile has no vectors yet. */
  listSearches(): Promise<{ searches: SavedSearch[]; max: number }>;
  saveSearch(name: string | undefined, params: Record<string, string>): Promise<SavedSearch>;
  deleteSearch(id: string): Promise<void>;
  /** Followed companies (max 10, 409 limit_reached). An older API answers 404 and the UI hides the feature. */
  listFollows(): Promise<{ follows: Follow[]; max: number }>;
  /** Idempotent per company; sending `push` on an existing follow changes it, so this is also the push toggle. */
  followCompany(company: string, push?: boolean): Promise<Follow>;
  unfollow(id: string): Promise<void>;
  markFollowSeen(id: string): Promise<void>;
  /** Saved-search alerts (max 5, 409 limit_reached). */
  listSearchAlerts(): Promise<{ alerts: SearchAlert[]; max: number }>;
  createSearchAlert(name: string | undefined, params: Record<string, string>, push?: boolean): Promise<SearchAlert>;
  updateSearchAlert(id: string, patch: { name?: string | null; push?: boolean }): Promise<SearchAlert>;
  deleteSearchAlert(id: string): Promise<void>;
  markSearchAlertSeen(id: string): Promise<void>;
  /** The bell (API migration 0096). An older API answers 404 and the bell stays hidden. */
  listNotifications(): Promise<{ notifications: AppNotification[]; unread: number }>;
  notificationsUnread(): Promise<{ unread: number }>;
  /** `clicked` also counts as viewed. 404 when the notification is not this user's. */
  markNotification(id: string, as: 'viewed' | 'clicked'): Promise<void>;
  markAllNotificationsRead(): Promise<void>;
  listCandidates(input?: number | CandidateQuery): Promise<CandidatesResponse>;
  /** Pro only. Starts on-demand full-set exact ranking across all jobs passing filters. 403 upgrade_required, 409 conflict, 429 daily_limit / builder_busy. */
  rankAll(filters?: Record<string, unknown>): Promise<RankAllStatus>;
  /** Current status of on-demand exact ranking (idle | running | ready). */
  rankAllStatus(): Promise<RankAllStatus>;
  /** Signed in. Up to 100 ids; an API without it answers 404 and callers show no estimate. */
  estimateMatches(jobIds: string[]): Promise<{ estimates: Record<string, Estimate> }>;
  // Account sync (career-agent-api src/saas/sync.ts): what the browser used to keep.
  getProfileDetails(): Promise<{ details: AccountDetails | null; updated_at: string | null }>;
  /** `keepalive`: the request outlives the page (a flush on pagehide; browsers cap such bodies at 64 KB). */
  putProfileDetails(details: AccountDetails, opts?: { keepalive?: boolean }): Promise<unknown>;
  listPipeline(): Promise<{ items: TrackedApplication[] }>;
  putPipelineItem(item: TrackedApplication, opts?: { keepalive?: boolean }): Promise<unknown>;
  deletePipelineItem(id: string): Promise<void>;
  /** Every score the account holds (0–100). */
  listScores(): Promise<{ scores: ServerScore[] }>;
  listDrafts(): Promise<{ drafts: SavedDraft[] }>;
  putDraft(draft: SavedDraft, opts?: { keepalive?: boolean }): Promise<unknown>;
  /** Adds what the account does not have yet; never overwrites. */
  importAccount(body: AccountImport): Promise<Record<string, number | boolean>>;
  /** GET /v1/account/export: everything stored for the account, as a JSON file. */
  exportAccount(): Promise<Blob>;
  // Stored files and AI usage (career-agent-api feat/storage-caps-push). An older API answers 404; callers hide the feature.
  listResumes(): Promise<{ resumes: StoredResume[] }>;
  /** `text` is what readResumeText() got from the file in this browser. 409 resume_limit over the plan's count. */
  uploadResume(input: { file: File; text: string; name?: string }): Promise<{ resume: StoredResume }>;
  /** One base resume with its structured content and, for a .tex, its source. */
  getResume(id: string): Promise<{ resume: BaseResume }>;
  /** Rename, or set (null: clear) the structured content tailoring edits. */
  updateResume(id: string, patch: { name?: string; data?: TailoredResume | null }): Promise<{ resume: StoredResume }>;
  resumeFile(id: string): Promise<Blob>;
  setPrimaryResume(id: string): Promise<unknown>;
  deleteResume(id: string): Promise<void>;
  listDocuments(): Promise<{ documents: StoredDocument[] }>;
  uploadDocument(input: { file: Blob; filename: string; kind: StoredDocument['kind']; company?: string; title?: string; jobId?: string; resumeId?: string }): Promise<{ document: StoredDocument }>;
  documentFile(id: string): Promise<Blob>;
  deleteDocument(id: string): Promise<void>;
  deleteDraft(key: string): Promise<void>;
  aiUsage(): Promise<AiUsage>;
  pushKey(): Promise<{ publicKey: string }>;
  pushSubscribe(sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<unknown>;
  pushUnsubscribe(endpoint: string): Promise<unknown>;
  /** Public, cached 5 minutes. An older API answers 404; callers fall back to the built-in extension id. */
  publicConfig(): Promise<PublicConfig>;
  // Telegram match alerts (Pro). An older API answers 404; Settings then hides the row.
  telegramStatus(): Promise<TelegramStatus>;
  /** A t.me link with a one-time code (15 minutes). 403 upgrade_required below Pro, 503 when the bot is not set up. */
  telegramLink(): Promise<{ url: string }>;
  telegramUnlink(): Promise<void>;
  /** Sends one test message to the linked chat. 409 `telegram_blocked`: the user blocked the bot; connect again. */
  telegramTest(): Promise<void>;
  /** The invite link and progress; 404 on an API without referrals (the invite card stays hidden). */
  /** Right after the sign-in that created the account. 404 unknown code, 409 the account already used one. */
  /** Public. The owner's /r/<code> pass link (career-agent-api src/saas/referralLinks.ts); counts a click. */
  refLinkInfo(code: string): Promise<{ valid: boolean; days?: number; credits?: number; plan?: PlanId; by_friend?: boolean }>;
  /** Signed in. The account's own invite link (made on first call) and its counts: pass days for a friend, and for you. 404 on an older API. */
  myInviteLink(): Promise<MyInviteLink>;
  /** Signed in. 409 with a plain message: already used one, paid plan, expired, maxed out. */
  redeemRefLink(code: string): Promise<{ ok: true; days?: number; credits?: number; plan?: PlanId; by_friend?: boolean }>;
}

/** `answer` is '' with `notes` saying why when the account has no profile or resume to answer from. */
export interface DraftAnswer { answer: string; grounded: boolean; notes: string }
export interface ExtensionToken { token: string; expiresAt: string }
/** GET /v1/config. storeUrl overrides the built-in Chrome Web Store link. */
export interface PublicConfig { extension: { storeUrl?: string; id: string; version?: string } }
/** `available`: the API has an alerts bot. `username`: the linked Telegram account's, when it has one. */
export interface TelegramStatus { available: boolean; linked: boolean; blocked?: boolean; username: string | null; linked_at: string | null }
/** `name`, `content_type`, `has_data`: absent on an older API (PDF only, no names). */
export interface StoredResume { id: string; name?: string; filename: string; content_type?: string; size: number; is_primary: boolean; has_data?: boolean; created_at: string }
export interface BaseResume extends StoredResume { data: TailoredResume | null; tex: string | null; text: string | null }
/** Drafts-page controls for POST /v1/ai/draft and /v1/ai/tailor (an older API ignores them). */
export type DraftTone = 'professional' | 'warm' | 'concise' | 'confident';
export type DraftEmphasis = 'impact' | 'leadership' | 'technical' | 'culture';
export type DraftMode = 'polish' | 'full';
export interface DraftOptions { tone?: DraftTone; emphasis?: DraftEmphasis[]; skills?: string[]; add_skills?: string[]; mode?: DraftMode; note?: string; extra?: string }
export interface TailorInput extends DraftOptions {
  job: { title: string; company: string; description: string };
  /** The posting's CareerAgent id, when the draft is for one: the chat token is bound to the job. */
  job_id?: string;
  profile?: AiProfile;
  resume_id?: string;
  base?: TailoredResume;
  tex?: string;
}
export type MatchEvidenceInput = Omit<TailorInput, 'job'> & { job: { title: string; company: string; description: string } };
export interface EvidenceRow { requirement: string; importance: 'must' | 'nice'; status: 'met' | 'partial' | 'missing'; evidence: string; verified: boolean }
export interface AtsMatch { score: number | null; matched: string[]; missing: string[] }
export interface MatchEvidenceResult {
  requirements: EvidenceRow[];
  ats: AtsMatch;
  gaps: { missing_must: string[]; partial: string[]; missing_keywords: string[] };
  creditsLeft: number;
}
/** A number or named thing in tailored text that the source resume does not contain (POST /v1/ai/tailor `warnings`). */
export interface TailorWarning { where: string; claim: string; kind: 'number' | 'term'; reason: string }
/** `resume` for a structured base, `tex` for a LaTeX one. An older API sends `resume`, string `changes` and `dropped` only. */
export interface TailorResult {
  resume?: TailoredResume;
  tex?: string;
  resume_id?: string;
  edits?: TailorEdit[];
  changes: string[];
  rejected?: string[];
  /** The fact-check gate: claims in the tailored text your resume does not support. Absent on an older API. */
  warnings?: TailorWarning[];
  notes?: string[];
  dropped?: string[];
  /** Lets this user chat on this draft for this job (POST /v1/ai/resume-chat); absent on an older API, which has no chat. */
  draft_token?: string;
  /** Chat turns the token allows. */
  chat_turns?: number;
  creditsLeft: number;
}
export interface ChatMessage { role: 'user' | 'assistant'; content: string }
/** The same job the draft was tailored for, and exactly one of `resume` or `tex`: the draft as it now stands. At most 20 messages, the last the user's. */
export interface ResumeChatInput {
  draft_token: string;
  job_id?: string;
  job?: { title?: string; company?: string; description?: string };
  resume?: TailoredResume;
  tex?: string;
  profile?: AiProfile;
  messages: ChatMessage[];
}
/** `resume` or `tex` back in the form sent; `reply` may be all there is when nothing needed changing. */
export interface ResumeChatResult {
  reply: string;
  resume?: TailoredResume;
  tex?: string;
  edits: TailorEdit[];
  changes: string[];
  rejected: string[];
  warnings: TailorWarning[];
  turns_left: number;
}
/** A generated file kept for the plan's retention (5 free / 30 Pro, 90 days). */
export interface StoredDocument {
  id: string;
  filename: string;
  kind?: 'tailored_resume' | 'cover_letter' | 'cold_email' | 'referral' | string;
  size: number;
  company?: string | null;
  title?: string | null;
  created_at: string;
  expires_at?: string | null;
  /** The base resume a tailored one came from. */
  resume_id?: string | null;
  job_id?: string | null;
}
/** This month's AI use per feature (jobs scored, or one per call) and tokens. The API has no per-feature daily cap. */
export interface AiUsage {
  plan: string;
  by_feature?: Record<string, number>;
  /** An older API: today's calls per feature. */
  today?: Record<string, number>;
  month_tokens: number;
  /** What each feature's daily cap counts: 'calls' or 'jobs'. Absent on an older API. */
  units?: Record<string, string>;
  /** The API's per-feature daily caps with their unit ('calls'), e.g. { score: { limit: 20, used: 1, unit: 'calls' } }. */
  daily_limits?: Record<string, { limit: number; used: number; unit?: string }>;
  /** Credits one call spends, by feature (bulk_evaluate, evaluate, draft, resume_import, tailor, answer). Absent on an older API. */
  weights?: Record<string, number>;
  limits: { daily?: Record<string, number>; today?: Record<string, number>; month_tokens?: number; rpm?: number };
  /** The monthly allowances, as in the session; absent on an older API. */
  usage?: Session['usage'];
}

/** What the server matches new postings against (For you, push alerts). */
export interface ServerProfile {
  headline?: string;
  skills: string[];
  target_roles: string[];
  locations: string[];
  excludes: string[];
  country?: string;
  /** 0–100; postings below it are not matched. */
  min_score: number;
  /** The email digest (Pro only); off unless the user turns it on in Settings › Notifications. */
  digest_enabled: boolean;
  /** Weekly (the API's default) goes out on Mondays. An older API drops it. */
  digest_frequency?: 'daily' | 'weekly';
  /** Web push for new matches; an older API drops both fields. */
  push_enabled?: boolean;
  /** One Telegram message per new match (Pro, Telegram linked); on unless false. An older API drops it. */
  telegram_instant?: boolean;
  open_to?: OpenTo;
  /** Optional resume text trimmed to max 6000 chars feeding profile embedding for job matching; an older API drops it. */
  resume_text?: string;
}
/** The full profile document: the profile, the search defaults and the postings pinned to For you. */
export interface AccountDetails { profile: CandidateProfile; filters: SearchDefaults; pins: string[] }
export interface ServerScore { id: string; score: number; verdict: JobEvaluation['verdict'] | null; reason: string; matches: string[]; gaps: string[]; scoredAt: string }
export interface AccountImport {
  details?: AccountDetails;
  pipeline?: TrackedApplication[];
  scores?: Array<{ id: string; score: number; verdict: JobEvaluation['verdict']; reason?: string; matches?: string[]; gaps?: string[]; scoredAt?: string }>;
  drafts?: SavedDraft[];
  answers?: Array<{ question: string; answer: string; updatedAt?: string }>;
}
/** A posting the server scored for this user. `score` is 0–100. */
/** similarity is cosine 0..1 (a ranking signal, not a percent of fit); score is the LLM score 0–100 once that job was scored. */
/** score is the AI score 0-100 once the job was scored; the rest is the no-AI estimate (absent on an API without it). */
export interface Candidate extends Estimate { job: Job; similarity: number | null }
export interface CandidatesResponse { mode: 'vector' | 'hybrid' | 'keyword' | 'exact' | 'skill_overlap'; has_more?: boolean; /** The stored list's count under the filters (first page of an exact list). */ total?: number | null; rank?: RankAllStatus; candidates: Candidate[]; total_estimated?: boolean; applied?: { max_depth?: number; dropped_filters?: string[] }; min_score?: number; hidden_below_min?: number; below_min?: Candidate[] }
/** POST /v1/searches: the query of GET /v1/jobs, kept to run later. 409 limit_reached at 21; 404 on an older API. */
export interface AppNotification {
  id: string; kind: 'platform' | 'suggestion' | 'alert'; title: string; body: string; link: string | null;
  created_at: string; viewed_at: string | null; clicked_at: string | null;
}
export interface Follow extends AlertState { id: string; company: string; last_seen_at: string; created_at: string }
export interface SearchAlert extends AlertState { id: string; name: string | null; params: Record<string, string>; last_seen_at: string; created_at: string }
export interface SavedSearch { id: string; name: string | null; params: Record<string, string>; created_at: string }
export interface CandidateQuery extends ForYouFilters { limit?: number; offset?: number }
export interface ServerMatch { job: Job; score: number; reason: string; scored_at: string; verdict?: JobEvaluation['verdict']; matches?: string[]; gaps?: string[] }

/**
 * The profile the AI routes see. No CTC figures (salary history is nobody's prompt input), no resume text (it duplicates the structured fields and would blow
 * the server's 20,000-character profile cap) and no voluntary EEO answers, which have no business in
 * a scoring or drafting prompt. src/lib/saas/ai.ts does the trimming.
 */
export type AiProfile = Omit<CandidateProfile, 'resumeText' | 'resumeFileName' | 'gender' | 'veteranStatus' | 'disabilityStatus' | 'updatedAt' | 'currentCtcFixedLpa' | 'currentCtcVariableLpa' | 'expectedCtcLpa'>;

/** A job to score: full text, or just an id from the jobs index (the server fills it in). */
export interface AiJob { id: string; title?: string; company?: string; location?: string; description?: string }
export type AiDraftKind = 'cover_letter' | 'cold_email' | 'referral' | 'linkedin_note' | 'answer';
export interface AiDraftInput extends DraftOptions {
  kind: AiDraftKind;
  job: { title: string; company: string; description?: string };
  profile: AiProfile;
  /** Required when kind is 'answer'. */
  question?: string;
}
export type ImportedProfile = Pick<CandidateProfile,
  'firstName' | 'lastName' | 'email' | 'phone' | 'location' | 'linkedinUrl' | 'githubUrl' | 'portfolioUrl' |
  'headline' | 'summary' | 'skills' | 'keyAccomplishments' | 'experiences' | 'education'> &
  // Left out when the resume does not say (and by an older API).
  Partial<Pick<CandidateProfile, 'totalExperienceYears' | 'graduationYear' | 'noticePeriodDays' | 'expectedCtcLpa'>> &
  { currentCtcLpa?: number | null; targetRoles?: string[] };

export interface CheckoutInput { plan?: PaidPlan; interval: BillingInterval; currency: Currency; mode?: 'subscription' | 'once' }
export interface CheckoutOrder {
  provider: 'razorpay' | 'stripe';
  /** Razorpay: subscription_id (sub_…) or, for mode once, order_id for Checkout.js. Stripe: hosted checkout URL. */
  orderId: string;
  keyId?: string;
  checkoutUrl?: string;
  amount: number;
  currency: Currency;
  /** Absent on an older API (Pro, subscription). */
  plan?: PaidPlan;
  mode?: 'subscription' | 'once';
  /** A switch to a lower plan: when its first charge falls (nothing is charged today). */
  startsAt?: string;
}

/** `status` may be one this build does not know yet: render it, never assume the list is closed. */
export interface Invoice { id: string; date: string; amount: number; currency: Currency; status: 'paid' | 'open' | 'failed' | 'refunded' | (string & {}); url: string | null;
 }

export class ApiError extends Error {
  status: number;
  /** The body's machine-readable `code` (resume_limit, ai_limit, ai_paused, …), '' when there is none. */
  code: string;
  body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
    this.code = typeof body.code === 'string' ? body.code : '';
  }
}

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  // A FormData body sets its own multipart content type. Every other POST/PUT/DELETE says JSON even with no body: the
  // API's CSRF check answers 415 without it (a sign-out that silently never happened). GETs skip it, to skip a preflight.
  const json = !(init.body instanceof FormData) && (init.body !== undefined || (init.method ?? 'GET') !== 'GET');
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error || `Request failed (${res.status})`, body && typeof body === 'object' ? body : {});
  }
  return res;
}

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await send(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json().catch(() => ({}))) as T;
}

export type FeedbackKind = 'bug' | 'job' | 'idea' | 'other';
export interface FeedbackInput { kind: FeedbackKind; message: string; page_url?: string; job_id?: string }
/** POST /v1/feedback. Signed in only (401 otherwise). 429: too many reports. */
export const sendFeedback = (input: FeedbackInput) => call<unknown>('/v1/feedback', { method: 'POST', body: JSON.stringify(input) });

/** GET /v1/features: which optional features the owner has on. Public. */
export const getFeatures = () => call<{ nl_search: boolean; similar_jobs: boolean }>('/v1/features');
/** POST /v1/ai/parse-query (free): a sentence to `{q, params}` where params are /v1/jobs query params. 503 feature_disabled, 429 rate limit, 502 model failed. */
export const parseSearchQuery = (q: string) => call<{ q: string; params: Record<string, string> }>('/v1/ai/parse-query', { method: 'POST', body: JSON.stringify({ q }) });

/** GET /v1/pipeline/extension-stats: applications the extension created, this month and all time. */
export const getExtensionStats = () => call<{ month: number; total: number }>('/v1/pipeline/extension-stats');

const form = (fields: Record<string, string | Blob | undefined>, filename?: string) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) (v instanceof Blob ? f.append(k, v, filename) : f.append(k, v));
  return f;
};
const enc = encodeURIComponent;

const http: SaasClient = {
  // The newer API answers 200 {user: null} when signed out; the older one 401.
  getSession: () => call<Session & { user?: unknown }>(SELFHOST ? '/v1/session' : '/v1/auth/session').then((s) => (s && s.user == null ? null : s)).catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
  // The API allows more sign-in emails per network when the bot-check JWT comes along.
  signInWithEmail: (email) => {
    let jwt: string | null = null;
    try { jwt = localStorage.getItem('careeragent_session_jwt') || sessionStorage.getItem('careeragent_session_jwt'); } catch { /* storage blocked: sign in without the bot-check JWT */ }
    return call('/v1/auth/email/start', { method: 'POST', body: JSON.stringify({ email }), headers: jwt ? { Authorization: `Bearer ${jwt}` } : {} });
  },
  verifyEmailCode: (email, code) => call('/v1/auth/email/verify', { method: 'POST', body: JSON.stringify({ email, code, attribution: signupAttribution() }) }),
  oauthUrl: (provider, returnTo) => {
    const attr = signupAttribution(); // a redirect carries no headers, so the first touch rides the start URL into the API's OAuth state
    return `${API_BASE_URL}/v1/auth/oauth/${provider}?return_to=${encodeURIComponent(returnTo)}${attr ? `&attr=${encodeURIComponent(JSON.stringify(attr))}` : ''}`;
  },
  signOut: () => call('/v1/auth/signout', { method: 'POST' }),
  listPlans: () => call('/v1/billing/plans'),
  getPricing: () => call('/v1/pricing'),
  extensionToken: () => call('/v1/auth/extension-token', { method: 'POST' }),
  createCheckout: (input) => call('/v1/billing/checkout', { method: 'POST', body: JSON.stringify(input) }),
  changePlan: (input) => call('/v1/billing/change-plan', { method: 'POST', body: JSON.stringify(input) }),
  confirmCheckout: (input) => call('/v1/billing/confirm', { method: 'POST', body: JSON.stringify(input) }),
  cancelSubscription: () => call('/v1/billing/subscription/cancel', { method: 'POST' }),
  listInvoices: () => call('/v1/billing/invoices'),
  deleteAccount: (confirm) => call('/v1/account', { method: 'DELETE', body: JSON.stringify({ confirm }) }),
  evaluate: (input) => call('/v1/ai/evaluate', { method: 'POST', body: JSON.stringify(input) }),
  draft: (input) => call('/v1/ai/draft', { method: 'POST', body: JSON.stringify(input) }),
  resumeImport: (input) => call('/v1/ai/resume-import', { method: 'POST', body: JSON.stringify(input) }),
  structureResume: (resumeId) => call('/v1/ai/resume-structure', { method: 'POST', body: JSON.stringify({ resume_id: resumeId }) }),
  draftAnswer: (input) => call('/v1/ai/draft-answer', { method: 'POST', body: JSON.stringify(input) }),
  // Asks for NDJSON: the API sends a {stage, message} line as each real step starts, then {stage:'done', result} or {stage:'error', status, body}.
  matchEvidence: (input) => call('/v1/ai/match-evidence', { method: 'POST', body: JSON.stringify(input) }),
  tailor: async (input, onStage) => {
    const res = await send('/v1/ai/tailor', { method: 'POST', body: JSON.stringify(input), headers: { Accept: 'application/x-ndjson' } });
    return readStages<TailorResult>(res, onStage, 'Tailoring failed.', 'The connection closed before the resume was ready. No credits were used; try again.');
  },
  resumeChat: async (input, onStage) => {
    const res = await send('/v1/ai/resume-chat', { method: 'POST', body: JSON.stringify(input), headers: { Accept: 'application/x-ndjson' } });
    return readStages<ResumeChatResult>(res, onStage, 'The AI could not edit the draft.', 'The connection closed before the AI answered. Your edits left were not used; try again.');
  },
  renderResume: (resume, format = 'pdf') => send(`/v1/resume/render${format === 'tex' ? '?format=tex' : ''}`, { method: 'POST', body: JSON.stringify(resume) }).then((r) => r.blob()),
  renderLatex: (tex) => send('/v1/resume/render-latex', { method: 'POST', body: JSON.stringify({ tex }) }).then((r) => r.blob()),
  getProfile: () => call('/v1/profile'),
  putProfile: (profile) => call('/v1/profile', { method: 'PUT', body: JSON.stringify(profile) }),
  listMatches: ({ limit = 50, before }) => call(`/v1/matches?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  listSearches: () => call('/v1/searches'),
  saveSearch: (name, params) => call('/v1/searches', { method: 'POST', body: JSON.stringify({ ...(name ? { name } : {}), params }) }),
  deleteSearch: (id) => call(`/v1/searches/${enc(id)}`, { method: 'DELETE' }),
  listFollows: () => call('/v1/follows'),
  // POST is idempotent per company and applies `push` when sent, so it doubles as the push update.
  followCompany: (company, push) => call('/v1/follows', { method: 'POST', body: JSON.stringify({ company, ...(push === undefined ? {} : { push }) }) }),
  unfollow: (id) => call(`/v1/follows/${enc(id)}`, { method: 'DELETE' }),
  markFollowSeen: (id) => call(`/v1/follows/${enc(id)}/seen`, { method: 'POST' }),
  listSearchAlerts: () => call('/v1/search-alerts'),
  createSearchAlert: (name, params, push) => call('/v1/search-alerts', { method: 'POST', body: JSON.stringify({ ...(name ? { name } : {}), params, ...(push === undefined ? {} : { push }) }) }),
  updateSearchAlert: (id, patch) => call(`/v1/search-alerts/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  listNotifications: () => call('/v1/notifications'),
  notificationsUnread: () => call('/v1/notifications/unread-count'),
  markNotification: (id, as) => call(`/v1/notifications/${enc(id)}/${as}`, { method: 'POST' }),
  markAllNotificationsRead: () => call('/v1/notifications/read-all', { method: 'POST' }),
  deleteSearchAlert: (id) => call(`/v1/search-alerts/${enc(id)}`, { method: 'DELETE' }),
  markSearchAlertSeen: (id) => call(`/v1/search-alerts/${enc(id)}/seen`, { method: 'POST' }),
  listCandidates: (input = 50) => {
    if (typeof input === 'number') return call(`/v1/matches/candidates?limit=${input}`);
    const { limit = 50, offset = 0, ...f } = input;
    return call(`/v1/matches/candidates?${candidateParams(f, limit, offset)}`);
  },
  rankAll: (filters) => call('/v1/matches/rank-all', { method: 'POST', body: JSON.stringify(filters ? { filters } : {}) }),
  rankAllStatus: () => call('/v1/matches/rank-all/status'),
  estimateMatches: (job_ids) => call('/v1/matches/estimate', { method: 'POST', body: JSON.stringify({ job_ids }) }),
  getProfileDetails: () => call('/v1/profile/details'),
  putProfileDetails: (details, o) => call('/v1/profile/details', { method: 'PUT', body: JSON.stringify({ details }), keepalive: o?.keepalive }),
  listPipeline: () => call('/v1/pipeline'),
  putPipelineItem: (item, o) => call(`/v1/pipeline/${enc(item.id)}`, { method: 'PUT', body: JSON.stringify({ item }), keepalive: o?.keepalive }),
  deletePipelineItem: (id) => call(`/v1/pipeline/${enc(id)}`, { method: 'DELETE' }),
  listScores: () => call('/v1/scores'),
  listDrafts: () => call('/v1/drafts'),
  putDraft: (draft, o) => call('/v1/drafts', { method: 'PUT', body: JSON.stringify({ draft }), keepalive: o?.keepalive }),
  importAccount: (body) => call('/v1/account/import', { method: 'POST', body: JSON.stringify(body) }),
  exportAccount: () => send('/v1/account/export').then((r) => r.blob()),
  listResumes: () => call('/v1/resumes'),
  uploadResume: ({ file, text, name }) => call('/v1/resumes', { method: 'POST', body: form({ file, text, name }, file.name) }),
  getResume: (id) => call(`/v1/resumes/${enc(id)}`),
  updateResume: (id, patch) => call(`/v1/resumes/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  resumeFile: (id) => send(`/v1/resumes/${enc(id)}/file`).then((r) => r.blob()),
  setPrimaryResume: (id) => call(`/v1/resumes/${enc(id)}/primary`, { method: 'PUT' }),
  deleteResume: (id) => call(`/v1/resumes/${enc(id)}`, { method: 'DELETE' }),
  listDocuments: () => call('/v1/documents'),
  // The API stores kind as tailored_resume | cover_letter | other.
  uploadDocument: ({ file, filename, kind, jobId, resumeId }) =>
    call('/v1/documents', { method: 'POST', body: form({ file, kind: kind === 'tailored_resume' || kind === 'cover_letter' ? kind : 'other', job_id: jobId, resume_id: resumeId }, filename) }),
  documentFile: (id) => send(`/v1/documents/${enc(id)}/file`).then((r) => r.blob()),
  deleteDraft: (key) => call(`/v1/drafts?key=${enc(key)}`, { method: 'DELETE' }),
  deleteDocument: (id) => call(`/v1/documents/${enc(id)}`, { method: 'DELETE' }),
  aiUsage: () => call('/v1/ai/usage'),
  pushKey: () => call('/v1/push/key'),
  pushSubscribe: (sub) => call('/v1/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  pushUnsubscribe: (endpoint) => call('/v1/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),
  publicConfig: () => call('/v1/config'),
  telegramStatus: () => call('/v1/telegram/link'),
  telegramLink: () => call('/v1/telegram/link', { method: 'POST' }),
  telegramUnlink: () => call('/v1/telegram/link', { method: 'DELETE' }),
  telegramTest: () => call('/v1/telegram/test', { method: 'POST' }),
  refLinkInfo: (code) => call(`/v1/ref/${encodeURIComponent(code)}`),
  myInviteLink: () => call('/v1/referrals/mine'),
  redeemRefLink: (code) => call(`/v1/ref/${encodeURIComponent(code)}/redeem`, { method: 'POST' }),
};

let client: SaasClient = http;
export const saas = (): SaasClient => client;
export const setSaasClient = (c: SaasClient) => { client = c; };
export const SAAS_MOCK = import.meta.env.VITE_SAAS_MOCK === '1';

/**
 * Reads an NDJSON progress stream (POST /v1/ai/tailor, /v1/ai/resume-chat): {stage, message} lines as real steps start,
 * then {stage:'done', result} or {stage:'error', status, body}. An older API (or an error before the stream began)
 * answers with one JSON body, returned as is; `send` has already thrown on an HTTP error status.
 */
async function readStages<T>(res: Response, onStage: ((message: string) => void) | undefined, failed: string, closed: string): Promise<T> {
  if (!res.body || !res.headers.get('content-type')?.includes('ndjson')) return (await res.json()) as T;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    buf += value ?? '';
    const lines = buf.split('\n');
    buf = done ? '' : lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) {
      const m = JSON.parse(line) as { stage: string; message?: string; result?: T; status?: number; body?: Record<string, unknown> };
      if (m.stage === 'done' && m.result) return m.result;
      if (m.stage === 'error') throw new ApiError(m.status ?? 500, String(m.body?.error ?? failed), m.body ?? {});
      if (m.message) onStage?.(m.message);
    }
    if (done) throw new ApiError(502, closed);
  }
}
