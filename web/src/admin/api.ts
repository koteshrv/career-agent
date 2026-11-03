import { ApiError } from '../lib/saas/client';
import type { Subscription, Usage } from '../lib/saas/types';

/** The owner's admin API (career-agent-api src/saas/admin.ts). Every route answers 401 signed out and 404 for a non-admin. */
// Same origin on the dashboard host: ops-api proxies /v1/admin-api/* to the API's /v1/admin/*.
const BASE = import.meta.env.VITE_ADMIN_API_BASE || '/v1/admin-api';

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const json = init.body !== undefined || (init.method ?? 'GET') !== 'GET';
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
}
export interface AdminUserRow { plan?: 'free' | 'basic' | 'pro'; id: string; email: string; name: string | null; email_verified: boolean; sign_in_method: string | null; created_at: string }
export interface AdminUserDetail {
  user: AdminUserRow & { deleted_at: string | null; is_admin: boolean };
  subscription: Subscription;
  usage: Usage;
  resumes: number;
  last_sign_in: string | null;
  last_seen: string | null;
  profile: { exists: boolean; updated_at: string | null };
  recent_ai_requests: { feature: string; model: string | null; credits: number; status: string; cost_usd: number | null; created_at: string }[];
  invoices: { id: string; provider: string; amount: number; currency: string; status: string; issued_at: string }[];
  admin_passes?: { id: string; plan: string; current_period_end: string }[];
  bonus_credits: { quarters: number; used_quarters: number; reason: string; expires_at: string }[];
}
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
export const adminUsers = (q: string, before?: string, plan = '') =>
  call<{ items: AdminUserRow[] }>(`/v1/admin/users?limit=30&q=${enc(q)}${plan ? `&plan=${plan}` : ''}${before ? `&before=${enc(before)}` : ''}`);
export const adminRevokePass = (id: string, subId: string) => call<void>(`/v1/admin/users/${id}/pass/${subId}`, { method: 'DELETE' });
export interface AdminGrowth {
  signups_by_day: { day: string; signups: number }[]; active_7d: number; active_30d: number; users: number; ever_paid: number;
  conversion_pct: number; paying: number; mrr_inr: number;
}
export const adminGrowth = () => call<AdminGrowth>('/v1/admin/growth');
/** CSV downloads are plain links: same origin, the session cookie rides along. */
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
/** Everything up to now counts as read in the overview. */
export const adminReportsSeen = () => post<void>('/v1/admin/reports/seen');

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

export interface AdminReport {
  source: 'feedback' | 'job_report'; id: string; created_at: string; kind_or_reason: string; message: string | null;
  page_url: string | null; job: { id: string; title: string; company: string; url: string } | null; user_email: string | null;
}
/** GET /v1/admin/reports, newest first; `before` is the last item's created_at. */
export const listAdminReports = (before?: string) =>
  call<{ items: AdminReport[] }>(`/v1/admin/reports?limit=50${before ? `&before=${enc(before)}` : ''}`);
