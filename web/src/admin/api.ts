import { ApiError } from '../lib/saas/client';
import type { Subscription, Usage } from '../lib/saas/types';

/** The owner's admin API (career-agent-api src/saas/admin.ts). Every route answers 401 signed out and 404 for a non-admin. */
// Same origin on the dashboard host: ops-api proxies /v1/admin-api/* to the API's /v1/admin/*.
const BASE = import.meta.env.VITE_ADMIN_API_BASE || '/v1/admin-api';

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const json = init.body !== undefined; // a content-type with an empty body is a 400 from Fastify (DELETE)
  const res = await fetch(BASE + path.replace(/^\/v1\/admin/, ''), {
    ...init,
    credentials: 'include',
    headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  if (!res.ok) {
    if (res.status === 401) throw new ApiError(401, 'not signed in', {});
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error || `Request failed (${res.status})`, body && typeof body === 'object' ? body : {});
  }
  if (res.status === 204) return undefined as T;
  return (await res.json().catch(() => ({}))) as T;
}
const post = <T>(path: string, body?: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
const enc = encodeURIComponent;

export interface AdminOverview {
  users: { total: number; signups_24h: number; signups_7d: number; by_plan: { free: number; basic: number; pro: number } };
  active_passes: number;
  credits_used_this_month: number;
  ai_requests_today: { total: number; ok: number; cost_usd: number };
  jobs: { total: number; active: number; visible: number };
  embeddings: { enabled: boolean; done: number | null; needed: number | null };
  reports_unread: number;
  reports: ReportCounts;
  announcement: { text: string; severity: 'info' | 'warning'; active: boolean; live: boolean; starts_at: string | null; ends_at: string | null } | null;
}
export interface AdminUserRow { plan?: 'free' | 'basic' | 'pro'; id: string; email: string; name: string | null; email_verified: boolean; sign_in_method: string | null; signup_source?: string | null; signup_medium?: string | null; signup_campaign?: string | null; signup_landing?: string | null; created_at: string; last_seen?: string | null; sessions_1d?: number; sessions_7d?: number }
/** Where an account came from, first touch: 'unknown' for accounts created before this was recorded (not 'direct'). */
export const signupSource = (u: Pick<AdminUserRow, 'signup_source' | 'signup_medium' | 'signup_campaign'>) =>
  u.signup_source ? [u.signup_source, u.signup_medium, u.signup_campaign].filter(Boolean).join(' / ') : 'unknown';
export interface AdminUserDetail {
  user: AdminUserRow & { deleted_at: string | null; is_admin: boolean };
  subscription: Subscription;
  usage: Usage;
  resumes: number;
  last_sign_in: string | null;
  last_seen: string | null;
  profile: { exists: boolean; updated_at: string | null };
  recent_ai_requests: AiRequestRow[];
  /** When the pass is provider='admin': a referral redemption made it, or the owner granted it. */
  pass_source?: 'referral' | 'admin_grant' | 'other' | null;
  tokens_30d?: { tokens_in: number; tokens_out: number; thought_tokens: number; requests: number };
  invoices: { id: string; provider: string; amount: number; currency: string; status: string; issued_at: string }[];
  admin_passes?: { id: string; plan: string; current_period_end: string }[];
  bonus_credits: { quarters: number; used_quarters: number; reason: string; expires_at: string }[];
  /** Rank all: the stored list and each extra country the user asked for (absent on an older API). */
  ranking?: {
    list: { state: string; version: number; ranked: number; scanned: number; total_estimate: number | null; started_at: string | null; finished_at: string | null; attempts: number; error: string | null; last_seen_at: string; current: boolean } | null;
    countries: { country: string; state: string; ranked: number; scanned: number; total_estimate: number | null; attempts: number; created_at: string; started_at: string | null; finished_at: string | null; error: string | null }[];
  };
}
/** One ai_requests row (metadata only). The detail columns are null on rows from before migration 0066. */
export interface AiRequestRow {
  feature: string; feature_label?: string; model: string | null; credits: number; credits_q: number | null; status: string; cost_usd: number | null; created_at: string;
  tokens_in: number | null; tokens_out: number | null; thought_tokens: number | null; latency_ms: number | null; attempts: number | null;
  models_tried: string | null; error_code: string | null;
}
export interface AiUsageGroup {
  group: string; feature_label?: string; requests: number; ok: number; failed: number; tokens_in: number; tokens_out: number; thought_tokens: number; credits: number;
  cost_usd: number; p50_latency_ms: number | null; p95_latency_ms: number | null; fallback_rate: number;
}
export type AiUsageBy = 'user' | 'model' | 'feature' | 'day';
export const adminAiUsage = (group: AiUsageBy, days: number) =>
  call<{ groups: AiUsageGroup[]; open_breakers: { model: string; until: string }[] }>(
    `/v1/admin/ai-usage?group=${group}&limit=200&from=${encodeURIComponent(new Date(Date.now() - days * 86_400_000).toISOString())}`);
export const adminUserAiRequests = (id: string, f: { status?: string; feature?: string }, offset: number) => {
  const p = new URLSearchParams({ limit: '50', offset: String(offset) });
  if (f.status) p.set('status', f.status);
  if (f.feature) p.set('feature', f.feature);
  return call<{ requests: AiRequestRow[]; has_more: boolean }>(`/v1/admin/users/${id}/ai-requests?${p}`);
};
export interface AdminJob {
  id: string; company: string; title: string; location: string | null; url: string; apply_url: string | null; ats_provider: string | null;
  status: string; is_flagged: boolean; hidden_reason: string | null; hidden_note: string | null; posted_at: string | null; created_at: string;
  last_verified_at: string | null; description_chars: number; reports: number; embedded: boolean | null;
}
export interface AdminPayments {
  invoices: { id: string; email: string | null; provider: string; amount: number; currency: string; status: string; url: string | null; issued_at: string }[];
  subscriptions: { id: string; email: string | null; provider: string; plan: string; status: string; interval: string; currency: string; amount: number; once: boolean; cancel_at_period_end: boolean; current_period_end: string | null; created_at: string }[];
}
export interface AdminAuditRow { id: string; admin_email: string; action: string; target: string | null; detail: Record<string, unknown>; created_at: string }
export type AdminTask = 'embed' | 'match' | 'digest';

export const adminOverview = () => call<AdminOverview>('/v1/admin/overview');
export const adminUsers = (q: string, offset = 0, plan = '', sort = '', dir = '') =>
  call<{ items: AdminUserRow[] }>(`/v1/admin/users?limit=30&q=${enc(q)}&offset=${offset}${plan ? `&plan=${plan}` : ''}${sort ? `&sort=${sort}&dir=${dir}` : ''}`);
export const adminRevokePass = (id: string, subId: string) => call<void>(`/v1/admin/users/${id}/pass/${subId}`, { method: 'DELETE' });
export interface AdminGrowth {
  signups_by_day: { day: string; signups: number }[]; active_7d: number; active_30d: number; users: number; ever_paid: number;
  conversion_pct: number; paying: number; mrr_inr: number;
}
export const adminGrowth = () => call<AdminGrowth>('/v1/admin/growth');
/** CSV downloads are plain links: same origin, the session cookie rides along. */
export const adminFileUrl = (userId: string, kind: 'resume' | 'document', id: string) => `${BASE}/users/${encodeURIComponent(userId)}/files/${kind}/${encodeURIComponent(id)}`;
export const adminCsvUrl = (what: 'users' | 'payments') => `${BASE}/export/${what}.csv`;

export interface AdminReferral {
  id: string; code: string; url: string; note: string; plan: string; days: number; max_redemptions: number | null; expires_at: string | null;
  active: boolean; created_by: string | null; created_at: string; clicks: number; unique_clicks: number; last_click_at: string | null;
  redemptions: number; conversions: number;
}
export interface AdminReferralDetail {
  link: AdminReferral; daily: { day: string; clicks: number; redemptions: number }[]; redeemers: { email: string; redeemed_at: string; paid: boolean }[];
}
export interface AdminUserReferral extends AdminReferral { owner_email: string | null; credits_earned: number }
export interface AdminReferrals {
  items: AdminReferral[]; user_links: AdminUserReferral[];
  user_totals: { links: number; clicks: number; redemptions: number; rewarded: number; credits_rewarded: number; rejected: number };
}
export const adminReferrals = () => call<AdminReferrals>('/v1/admin/referrals');
export const adminCreateReferral = (b: { note: string; days: number; max_redemptions?: number | null; expires_at?: string | null }) =>
  post<{ code: string; url: string }>('/v1/admin/referrals', b);
export const adminPatchReferral = (id: string, b: { note?: string; active?: boolean; max_redemptions?: number | null; expires_at?: string | null }) =>
  call<unknown>(`/v1/admin/referrals/${id}`, { method: 'PATCH', body: JSON.stringify(b) });
export const adminDeleteReferral = (id: string) => call<unknown>(`/v1/admin/referrals/${id}`, { method: 'DELETE' });
export const adminReferral = (id: string) => call<AdminReferralDetail>(`/v1/admin/referrals/${id}`);
export const adminUser = (id: string) => call<AdminUserDetail>(`/v1/admin/users/${id}`);
export const adminGrantCredits = (id: string, amount: number, reason: string) => post(`/v1/admin/users/${id}/credits`, { amount, reason });
export const adminGrantPass = (id: string, plan: 'basic' | 'pro', days: number) => post(`/v1/admin/users/${id}/pass`, { plan, days });
export const adminDeleteUser = (id: string, confirm: string) =>
  call<void>(`/v1/admin/users/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm }) });
/** `key`: a job id or its URL. */
export const adminJob = (key: string) => call<{ job: AdminJob }>(`/v1/admin/jobs/${enc(key)}`);
export const adminHideJob = (id: string, reason: string) => post<{ job: AdminJob }>(`/v1/admin/jobs/${id}/hide`, { reason });
export const adminUnhideJob = (id: string) => post<{ job: AdminJob }>(`/v1/admin/jobs/${id}/unhide`);
export const adminDeleteJob = (id: string) => call<void>(`/v1/admin/jobs/${id}`, { method: 'DELETE' });
export const adminHideCompany = (company: string, reason: string, dry_run: boolean) =>
  post<{ dry_run: boolean; count: number; sample?: { id: string; title: string }[] }>('/v1/admin/companies/hide', { company, reason, dry_run });
export const adminUnhideCompany = (company: string) => post<{ count: number }>('/v1/admin/companies/unhide', { company });
export const adminPayments = () => call<AdminPayments>('/v1/admin/payments?limit=100');
export const adminRun = (task: AdminTask) => post<{ task: AdminTask; ms: number; summary: Record<string, unknown> }>(`/v1/admin/run/${task}`);
export const adminAudit = () => call<{ items: AdminAuditRow[] }>('/v1/admin/audit?limit=200');
/** GET /v1/admin/system: ops-api's host, AI, pipeline and supervisor JSON passed through. Every field may be missing or null. */
export interface AdminSystem {
  configured: boolean;
  host?: {
    host?: string; at?: string; cpuPercent?: number | null;
    load?: { one?: number; five?: number; fifteen?: number; cores?: number } | null;
    memory?: { total?: number; available?: number; used?: number; swapTotal?: number; swapUsed?: number } | null;
    uptimeSeconds?: number | null; temperatureC?: number | null;
    disks?: { path?: string; total?: number; used?: number; free?: number }[] | null;
    gpu?: { name?: string; utilization?: number; temperature?: number; memory_used?: number; memory_total?: number } | null;
    containers?: { name?: string; state?: string; status?: string; image?: string }[] | null;
    apiHealth?: Record<string, unknown> | null;
  } | null;
  ai?: { day?: string; updatedAt?: string; limits?: { rpd?: number } & Record<string, unknown>; slots?: { key?: string; model?: string; requests?: number; in_tokens?: number; out_tokens?: number; r429?: number; jobs?: number }[] } | null;
  pipeline?: { stages?: { stage?: string; started_at?: string; finished_at?: string; ok?: boolean; counts?: unknown; note?: string; detail?: unknown }[] } | null;
  supervisor?: { at?: string; paused?: boolean; notes?: unknown[]; actions?: { at?: string; what?: string }[] } | null;
}
export const adminSystem = () => call<AdminSystem>('/v1/admin/system');

export type ReportStatus = 'new' | 'seen' | 'handled' | 'dismissed';
export type ReportCounts = Record<ReportStatus, number>;
export interface AdminReport {
  source: 'feedback' | 'job_report'; id: string; created_at: string; type: string; kind_or_reason: string; message: string | null;
  page_url: string | null; job: { id: string; title: string; company: string; url: string; hidden: boolean } | null;
  user_id: string | null; user_email: string | null; status: ReportStatus; admin_note: string | null; handled_by: string | null; handled_at: string | null;
  reporter_ip?: string | null; visitor_id?: string | null; // job reports: ip-hash prefix and visitor id, to tell anonymous reporters apart
}
export interface ReportFilter { status?: string; type?: string; from?: string; to?: string }
/** GET /v1/admin/reports, newest first; `before` is the last item's created_at. */
export const listAdminReports = (f: ReportFilter, before?: string) => {
  const p = new URLSearchParams({ limit: '50' });
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  if (before) p.set('before', before);
  return call<{ items: AdminReport[]; counts: ReportCounts }>(`/v1/admin/reports?${p}`);
};
export const adminPatchReport = (r: Pick<AdminReport, 'source' | 'id'>, b: { status?: ReportStatus; note?: string }) =>
  call<{ report: Pick<AdminReport, 'status' | 'admin_note' | 'handled_by' | 'handled_at'>; counts: ReportCounts }>(`/v1/admin/reports/${r.source}/${r.id}`, { method: 'PATCH', body: JSON.stringify(b) });
export const adminBulkReports = (items: Pick<AdminReport, 'source' | 'id'>[], status: ReportStatus) =>
  post<{ changed: number; counts: ReportCounts }>('/v1/admin/reports/bulk', { status, items: items.map(({ source, id }) => ({ source, id })) });
export const adminReportsSeen = () => post<{ count: number; counts: ReportCounts }>('/v1/admin/reports/seen');

export interface AdminAnnouncement {
  id: string; text: string; link_href: string | null; link_label: string | null; severity: 'info' | 'warning';
  starts_at: string | null; ends_at: string | null; active: boolean; updated_by: string | null; updated_at: string;
}
export type AnnouncementInput = {
  text: string; severity: 'info' | 'warning'; link_href: string | null; link_label: string | null; starts_at: string | null; ends_at: string | null; active: boolean;
};
export const adminAnnouncement = () => call<{ announcement: AdminAnnouncement | null; live: boolean }>('/v1/admin/announcement');
export const adminSetAnnouncement = (b: AnnouncementInput) => call<{ live: boolean }>('/v1/admin/announcement', { method: 'PUT', body: JSON.stringify(b) });
export const adminClearAnnouncement = () => call<void>('/v1/admin/announcement', { method: 'DELETE' });

export type NoteKind = 'platform' | 'suggestion' | 'alert';
export interface AdminBroadcast {
  id: string; kind: NoteKind; title: string; body: string; link: string | null; audience: { active_days?: number } | null;
  created_by: string | null; created_at: string; delivered: number; viewed: number; clicked: number;
  /** Sent with "Also send as email": mail counts from email_log (Brevo's webhook fills opened and clicked), `pending` still waiting for the daily cap. */
  email: boolean; email_stats: { emailed: number; opened: number; clicked: number; failed: number; pending: number } | null;
}
export interface BroadcastInput { kind: NoteKind; title: string; body?: string; link?: string; active_days?: number; email?: boolean; push?: boolean }
export interface BroadcastUser { user_id: string; email: string; at: string }
export const adminNotifications = () => call<{ broadcasts: AdminBroadcast[] }>('/v1/admin/notifications');
export const adminSendNotification = (b: BroadcastInput) => post<{ id: string; delivered: number; email: boolean; email_queued: number; push?: boolean }>('/v1/admin/notifications', b);
export const adminNotification = (id: string) => call<{ broadcast: AdminBroadcast; viewers: BroadcastUser[]; clickers: BroadcastUser[]; email_openers: BroadcastUser[]; email_clickers: BroadcastUser[]; limit: number }>(`/v1/admin/notifications/${enc(id)}`);
export const adminBroadcastPreview = (activeDays?: number) => call<{ recipients: number; email_recipients: number; email_configured: boolean; push_recipients?: number; push_configured?: boolean }>(`/v1/admin/notifications/preview${activeDays ? `?active_days=${activeDays}` : ''}`);
export const adminBroadcastTestEmail = (b: { title: string; body?: string; link?: string }) => post<{ sent_to: string }>('/v1/admin/notifications/test-email', b);

export interface AdminFeatures {
  digest_enabled: boolean; digest_weekday: number | null; digest_max_items: number;
  nl_search_enabled: boolean; similar_jobs_enabled: boolean;
  first_tailor_bonus_enabled: boolean; first_tailor_bonus_credits: number;
}
export const adminFeatures = () => call<AdminFeatures>('/v1/admin/features');
export const adminSetFeatures = (b: Partial<AdminFeatures>) => call<AdminFeatures>('/v1/admin/features', { method: 'PUT', body: JSON.stringify(b) });

export const ACTIVITY_TYPES = ['signin', 'resume', 'ai', 'draft', 'pipeline', 'payment', 'referral', 'email', 'report', 'admin', 'event'] as const;
export interface ActivityItem { at: string; k: string; type: string; title: string; meta: Record<string, unknown> }
export interface AdminActivity { items: ActivityItem[]; next: string | null; pipeline?: Record<string, { count: number; extension: number }> }
export const adminActivity = (id: string, types: string[], before?: string) =>
  call<AdminActivity>(`/v1/admin/users/${id}/activity?limit=40${types.length ? `&types=${types.join(',')}` : ''}${before ? `&before=${enc(before)}` : ''}`);

// --- Product Analytics & System API Metrics ---

/** GET /v1/admin/live (contract v2 section 5): users counted from events AND server facts, deduped by user. */
export interface AdminLiveUser { id: string; email: string | null; last_at: string; last_what: string | null }
export interface AdminLive {
  window: number | string;
  active_users: number;
  sessions: number;
  by_source?: { events: number; server: number };
  users: AdminLiveUser[];
}
/** GET /v1/admin/live?window=5|30|60 (minutes) */
export const adminLive = (window: 5 | 30 | 60 = 5) =>
  call<AdminLive>(`/v1/admin/live?window=${window}`);

/** `actor`: system = our own jobs (embed, enrichment), visitor = an unauthenticated browser event, user = a signed-in person. Older APIs omit it. */
export type Actor = 'user' | 'system' | 'visitor';
export interface AdminActivityFeedItem {
  at: string;
  user_id: string | null;
  email: string | null;
  actor?: Actor;
  type: string;
  summary: string;
  status: string | number | null;
  job_id?: string;
}
export interface AdminActivityFeed {
  items: AdminActivityFeedItem[];
  next: string | null;
}
export interface ActivityFilter { user?: string; types?: string[]; status?: string; system?: boolean; since?: string; until?: string; rangeMin?: number /** sliding window: last N minutes, recomputed on every request */ }
/** GET /v1/admin/activity-feed?before=&limit=50&types=&user=&status=&system=0|1&since=&until= (all filtering is server side). */
export const adminActivityFeed = (f: ActivityFilter = {}, before?: string, limit = 50) => {
  const p = new URLSearchParams({ limit: String(limit) });
  if (f.types?.length) p.set('types', f.types.join(','));
  if (f.user) p.set('user', f.user);
  if (f.status) p.set('status', f.status);
  p.set('system', f.system ? '1' : '0');
  if (f.rangeMin) p.set('since', new Date(Date.now() - f.rangeMin * 60_000).toISOString());
  else if (f.since) p.set('since', f.since);
  if (f.until) p.set('until', f.until);
  if (before) p.set('before', before);
  return call<AdminActivityFeed>(`/v1/admin/activity-feed?${p}`);
};

export interface AdminProductMetrics {
  dau: number;
  wau: number;
  mau: number;
  unsigned?: {
    dau: number;
    wau: number;
    mau: number;
    raw_dau: number;
    raw_wau: number;
    raw_mau: number;
  };
  dau_series_30d: { day: string; users: number }[];
  unsigned_series_30d?: { day: string; users: number }[];
  new_users_series_30d?: { day: string; users: number }[];
  conversions_series_30d?: { day: string; users: number }[];
  top_users_7d: {
    user_id: string;
    email: string | null;
    ai_requests: number;
    searches: number;
    applies: number;
    events: number;
  }[];
  retention: {
    cohort_day: string;
    size: number;
    d1: number | null;
    d7: number | null;
    d30: number | null;
  }[];
  funnel_7d: {
    signups: number;
    profile_done: number;
    first_search: number;
    first_apply: number;
    first_ai: number;
  };
  ai: {
    requests: number;
    failed: number;
    failure_rate: number;
    out_of_credits: number;
  };
  conversions?: {
    total_users: number;
    signups_24h: number;
    signups_7d: number;
    signups_30d: number;
    ever_paid: number;
    paying_now: number;
    active_passes: number;
    mrr_inr: number;
    paid_30d: number;
    signup_to_paid_pct: number;
    visitor_to_signup_7d_pct: number | null;
    visitor_to_signup_30d_pct: number | null;
    engaged_visitors_7d: number;
    engaged_visitors_30d: number;
    referral_redemptions_7d: number;
    referral_redemptions_30d: number;
    funnel_30d: {
      visitors: number;
      signups: number;
      profile_done: number;
      first_search: number;
      first_apply: number;
      first_ai: number;
      paid: number;
    };
    signups_by_method_30d: { method: string; users: number; paid: number }[];
  };
}
/** GET /v1/admin/metrics/product */
export const adminProductMetrics = () =>
  call<AdminProductMetrics>('/v1/admin/metrics/product');

export interface ApiMetricRoute {
  route: string;
  count: number;
  errors4xx: number;
  errors5xx: number;
  p50_ms: number;
  p95_ms: number;
}
export interface AdminApiMetrics {
  window: number;
  routes: ApiMetricRoute[];
  totals: {
    count: number;
    errors5xx: number;
    p95_ms: number;
  };
  since?: string;
}
/** GET /v1/admin/api-metrics?window=15|60|1440 */
export const adminApiMetrics = (window: 15 | 60 | 1440 = 60) =>
  call<AdminApiMetrics>(`/v1/admin/api-metrics?window=${window}`);

// --- Contract v2: errors, cron runs, retention, AI cost, extension ---

export interface ErrorRow {
  id: number; at: string; req_id: string | null; method: string | null; route: string | null; status: number | null; user_id: string | null;
  user_email?: string | null; source: 'api' | 'cron' | 'client' | string; message: string | null; body_excerpt?: string | null; stack?: string | null; ua?: string | null;
}
export interface ErrorFilter { since?: string; status?: string; route?: string; source?: string; q?: string; req_id?: string }
/** GET /v1/admin/errors (newest first; `before` is the last item's id). */
export const adminErrors = (f: ErrorFilter, before?: number) => {
  const p = new URLSearchParams({ limit: '50' });
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  if (before != null) p.set('before', String(before));
  return call<{ items: ErrorRow[]; next_before: number | null }>(`/v1/admin/errors?${p}`);
};
export const adminError = (id: number) => call<ErrorRow>(`/v1/admin/errors/${id}`);

export interface CronRun { id: number; job: string; started_at: string; finished_at: string | null; status: 'ok' | 'error' | 'timeout' | 'running' | string; duration_ms: number | null; error: string | null; stats: Record<string, unknown> | null }
export interface CronSummary { job: string; last_run_at: string | null; last_status: string | null; ok_24h: number; fail_24h: number; avg_ms_24h: number | null }
export const adminCronRuns = (f: { job?: string; status?: string } = {}) => {
  const p = new URLSearchParams({ limit: '50' });
  if (f.job) p.set('job', f.job);
  if (f.status) p.set('status', f.status);
  return call<{ items: CronRun[]; summary: CronSummary[] }>(`/v1/admin/cron-runs?${p}`);
};

export interface AdminRetention { days: number; tables: { name: string; rows: number; oldest: string | null }[]; docker_log: unknown }
export const adminRetention = () => call<AdminRetention>('/v1/admin/retention');

/** One row of GET /v1/admin/ai-cost. Costs are an ESTIMATE from a price table; `cost_usd` null = unknown model (never 0). */
export interface AiCostRow {
  key: string; key2?: string; scope?: 'system' | 'user'; feature_label?: string; requests: number; ok: number; failed: number;
  in: number; out: number; thought: number; total: number; avg_in: number; avg_out: number; avg_thought: number; cost_usd: number | null; avg_cost_usd_per_ok: number | null;
}
export interface AiCostTotals { requests: number; ok: number; failed: number; in: number; out: number; thought: number; total: number; cost_usd: number | null }
export type AiCostGroup = 'model' | 'feature' | 'user' | 'day' | 'model_feature';
export interface AiCost { totals: AiCostTotals; totals_by_scope?: Partial<Record<'system' | 'user', AiCostTotals>>; rows: AiCostRow[]; pricing_note: string }
export const adminAiCost = (group: AiCostGroup, days: number) => call<AiCost>(`/v1/admin/ai-cost?days=${days}&group=${group}`);
export interface AiPerOperation { feature: string; feature_label?: string; model: string | null; count: number; avg_in: number; avg_out: number; avg_thought: number; avg_cost_usd: number | null; p95_total_tokens: number | null }
export const adminAiPerOperation = (days: number) => call<AiPerOperation[]>(`/v1/admin/ai-cost/per-operation?days=${days}`);
export interface AiPerUser { user_id: string; email: string | null; requests: number; in: number; out: number; thought: number; cost_usd: number | null }
export const adminAiPerUser = (days: number) => call<AiPerUser[]>(`/v1/admin/ai-cost/per-user?days=${days}&limit=50`);

export interface AdminExtension {
  installed_users: number; active_7d: number; active_1d: number; versions: { version: string; users: number }[]; daily: { day: string; users: number }[];
  users: { id: string; email: string; last_seen: string; version: string | null; applies: number; autofills: number }[];
}
export interface AdminUploads {
  resumes: { id: string; name: string; filename: string; content_type: string; size: number; sha256: string; is_primary: boolean; created_at: string; text: string | null; text_len: number | null; flags: string[] }[];
  documents: { id: string; kind: string; filename: string; content_type: string; size: number; sha256: string; created_at: string }[];
  feedback: { id: string; kind: string; status: string; created_at: string; message: string | null; flags: string[] }[];
}
export const adminUploads = (id: string) => call<AdminUploads>(`/v1/admin/users/${encodeURIComponent(id)}/uploads`);
export const adminExtension = (days = 30) => call<AdminExtension>(`/v1/admin/extension?days=${days}`);

/** Editable cost settings + the full cost summary (contract v2 addendum). Every figure is an ESTIMATE; a null price means "not set" and its cost is left out, never counted as 0. */
export interface ModelPrice { in_per_m: number | null; out_per_m: number | null; thinking_per_m: number | null; cached_in_per_m: number | null; currency?: 'USD'; note: string | null }
export type FixedCategory = 'compute' | 'jd_pulling' | 'other';
export interface FixedCost { id: string; name: string; monthly_amount: number; currency: 'USD' | 'INR'; category: FixedCategory; note: string | null }
export interface CostSettings { model_prices: Record<string, ModelPrice>; fixed_costs: FixedCost[]; fx: { usd_inr: number }; models_seen: { model: string; requests_30d: number }[] }
export type CostSettingsInput = Partial<Pick<CostSettings, 'model_prices' | 'fixed_costs' | 'fx'>>;
export const adminCostSettings = () => call<CostSettings>('/v1/admin/cost-settings');
export const adminSaveCostSettings = (b: CostSettingsInput) => call<CostSettings>('/v1/admin/cost-settings', { method: 'PUT', body: JSON.stringify(b) });

export interface CostSummary {
  period: { days: number; from: string; to: string }; currency: 'USD'; fx?: { usd_inr: number }; usd_inr?: number;
  users: { total: number; active_period: number; paying: number };
  totals: { ai_user_ops: number | null; ai_enrichment: number | null; ai_other_system: number | null; jd_pulling_fixed: number; compute_fixed: number; other_fixed: number; total: number | null };
  per_user: { total_per_active_user: number | null; ai_per_active_user: number | null; compute_per_active_user: number | null; total_per_registered_user: number | null };
  daily: { day: string; ai_user_ops: number | null; ai_enrichment: number | null; compute: number; jd_pulling: number; total: number | null; active_users: number; cost_per_active_user: number | null }[];
  monthly: { month_to_date: number | null; projected_month_end: number | null; per_active_user_projected: number | null };
  by_model: { model: string; requests: number; in: number; out: number; thought: number; cost: number | null }[];
  by_feature: { feature: string; feature_label?: string; requests: number; in?: number; out?: number; thought?: number; cost: number | null }[];
  by_operation: { feature: string; feature_label?: string; model: string | null; count: number; avg_cost: number | null; avg_tokens_in: number; avg_tokens_out: number; avg_tokens_thought: number }[];
  unpriced: { model: string; requests: number }[];
}
export const adminCostSummary = (days: number) => call<CostSummary>(`/v1/admin/cost-summary?days=${days}`);

/** Public job page (the admin site is on another host, so absolute). */
export const jobUrl = (id: string) => `https://careeragent.fyi/jobs/${id}`;

export interface EmailSettings {
  pass_enabled: boolean; expiry_enabled: boolean; expiry_days: number;
  welcome_enabled: boolean; winback_enabled: boolean; winback_dry_run: boolean;
  first_after_days: number; second_after_days: number; min_gap_days: number; send_hour_ist: number; daily_cap: number;
}
export interface EmailCampaignStat { campaign: string; sent: number; opened: number; clicked: number; returned: number; bounced_or_out: number; last_sent: string | null }
export interface AdminEmail { settings: EmailSettings; stats: EmailCampaignStat[]; configured: boolean; webhook_url: string }
export const adminEmail = () => call<AdminEmail>('/v1/admin/email');
export const adminSaveEmail = (b: Partial<EmailSettings>) => call<EmailSettings>('/v1/admin/email/settings', { method: 'PUT', body: JSON.stringify(b) });
export const adminEmailPreview = () => post<{ dry?: boolean; room?: number; would_send?: number; sample?: { to: string; stage: number }[]; status?: string }>('/v1/admin/email/preview');
export const adminEmailRun = () => post<{ sent?: number; failed?: number; room?: number; status?: string }>('/v1/admin/email/run');
export const adminEmailTest = (kind: string) => post<{ sent_to: string }>('/v1/admin/email/test', { kind });

export const adminEmailRotateWebhook = () => post<{ webhook_url: string }>('/v1/admin/email/webhook/rotate');

export type VisitorFunnelStep = 'visit' | 'search' | 'job_view' | 'upgrade_view' | 'signup';

export interface AdminVisitorsResponse {
  days: number;
  visitors: {
    today: number;
    d7: number;
    d30: number;
  };
  engaged_visitors?: {
    today: number;
    d7: number;
    d30: number;
  };
  funnel: {
    step: VisitorFunnelStep;
    visitors: number;
  }[];
  conversion_funnel?: {
    engaged: number;
    apply_click: number;
    paid: number;
  };
  by_country: {
    country: string;
    visitors: number;
    engaged?: number;
    events: number;
  }[];
  by_region: {
    country: string;
    region: string;
    visitors: number;
  }[];
  by_city: {
    country: string;
    region: string;
    city: string;
    visitors: number;
  }[];
  /** First visit per visitor, by utm_source (else referring host, else 'direct'); optional: an older API omits it. */
  by_source?: { source: string; medium: string; campaign: string; visitors: number; signups: number }[];
  by_effective_source?: { channel: string; raw_source: string; invite_note: string; signups: number; activated: number; paid: number }[];
  by_landing?: { landing: string; signups: number; paid: number }[];
  by_method?: { method: string; signups: number; paid: number }[];
}

export const adminVisitors = (days = 7) => call<AdminVisitorsResponse>(`/v1/admin/visitors?days=${days}`);


/** GET /v1/admin/meili: Meilisearch sync health. Any value may be null (never synced, Meilisearch unreachable). */
export interface AdminMeili {
  enabled: boolean;
  url: string | null;
  index: string | null;
  last_sync_at: string | null;
  cursor: string | null;
  lag_seconds: number | null;
  doc_count: number | null;
  is_indexing: boolean | null;
  last_error: string | null;
  postgres_docs: number | null;
  pending_changes: number | null;
  drift: number | null;
  enqueued_tasks: number | null;
  runs: { job: 'meili-sync' | 'meili-reconcile' | string; status: string; started_at: string; finished_at: string | null; error: string | null; stats: Record<string, unknown> | null }[];
}
export const adminMeili = () => call<AdminMeili>('/v1/admin/meili');
