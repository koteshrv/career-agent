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
export interface AdminUserRow { id: string; email: string; name: string | null; email_verified: boolean; sign_in_method: string | null; created_at: string }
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
export const adminUsers = (q: string, before?: string) =>
  call<{ items: AdminUserRow[] }>(`/v1/admin/users?limit=30&q=${enc(q)}${before ? `&before=${enc(before)}` : ''}`);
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

export interface AdminSystem {
  configured: boolean;
  host?: { host: string; cpuPercent: number | null; load: number[] | null; memory: { total: number; used: number }; uptimeSeconds: number; temperatureC: number | null; disks: { mount?: string; path?: string; total?: number; used?: number }[]; gpu: unknown; containers?: { name: string; state?: string; status?: string }[] | null } | null;
  ai?: { day?: string; updatedAt?: string; slots: { key: string; model: string; requests?: number; in_tokens?: number; out_tokens?: number; r429?: number }[] } | null;
  pipeline?: unknown;
  supervisor?: unknown;
}
export const adminSystem = () => call<AdminSystem>('/v1/admin/system');

export interface AdminReport {
  source: 'feedback' | 'job_report'; id: string; created_at: string; kind_or_reason: string; message: string | null;
  page_url: string | null; job: { id: string; title: string; company: string; url: string } | null; user_email: string | null;
}
/** GET /v1/admin/reports, newest first; `before` is the last item's created_at. */
export const listAdminReports = (before?: string) =>
  call<{ items: AdminReport[] }>(`/v1/admin/reports?limit=50${before ? `&before=${enc(before)}` : ''}`);
