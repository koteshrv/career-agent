import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { computeJobFingerprint, escapeLike, isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { deleteAccount } from './auth';
import { geminiClient } from './ai';
import { featureLabel } from './aiPricing';
import { DAY_START } from './caps';
import { accountFor, CREDITS_PRO, getUsage } from './credits';
import { getSubscription, type PaidPlan } from './billing';
import { runDigestLocked } from './digest';
import { countryScope, vectorReady } from './embed';
import { runEmbeddingLocked, startMatchRun } from './matching';
import { adminEmails, proxyAdmin, SaasError } from './session';

/**
 * The owner's admin area, /v1/admin/*: reachable only through the dashboard proxy (ops-api, behind Cloudflare Access),
 * which sends ADMIN_PROXY_TOKEN and the verified address from the ADMIN_EMAILS allowlist (see proxyAdmin). The normal
 * user session cookie (ca_session) is NOT accepted here, from the public domain or anywhere: everything else is 401.
 * Every write lands in admin_audit (0040). Reads never touch private content (resume text, profile, drafts, scores).
 */
export async function requireAdmin(request: FastifyRequest): Promise<{ id: string | null; email: string }> {
  const proxied = proxyAdmin(request);
  if (proxied) return proxied;
  throw new SaasError(401, 'unauthenticated', 'Not signed in.');
}

export const audit = (admin: { email: string }, action: string, target: string | null, detail: Record<string, unknown> = {}) =>
  pool.query('INSERT INTO admin_audit (admin_email, action, target, detail) VALUES ($1, $2, $3, $4::jsonb)', [
    admin.email, action, target, JSON.stringify(detail),
  ]);

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };
/** Extends the user's live admin pass of the same plan, else starts one (stacking after any live paid period). Shared with referral redemption. */
export async function grantAdminPass(q: Q, userId: string, days: number, idPrefix = 'admin', plan: PaidPlan = 'pro'): Promise<{ extended: boolean; subscriptionId: string }> {
  const extended = await q.query(
    `UPDATE subscriptions SET current_period_end = current_period_end + make_interval(days => $2::int), updated_at = now()
     WHERE id = (SELECT id FROM subscriptions WHERE user_id = $1 AND provider = 'admin' AND plan = $3 AND status = 'active'
                 AND current_period_end > now() ORDER BY current_period_end DESC LIMIT 1)
     RETURNING id`,
    [userId, days, plan]
  );
  if (extended.rowCount) return { extended: true, subscriptionId: extended.rows[0].id };
  const ins = await q.query(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount,
       current_period_start, current_period_end, cancel_at_period_end, once, credits)
     VALUES ($1, 'admin', $2, $4, 'active', 'month', 'INR', 0, now(),
       -- Stacks after a live paid period, so a short grant never shortens what the user already paid for.
       GREATEST(now(), COALESCE((SELECT MAX(current_period_end) FROM subscriptions WHERE user_id = $1 AND status = 'active'), now()))
         + make_interval(days => $3::int), TRUE, TRUE, $5) RETURNING id`,
    [userId, `${idPrefix}_${randomUUID()}`, days, plan, CREDITS_PRO]
  );
  return { extended: false, subscriptionId: ins.rows[0].id };
}

const STATUSES = ['new', 'seen', 'handled', 'dismissed'] as const;
/** Report counts per triage status over both report tables (feedback and job reports). */
export async function reportCounts() {
  const { rows } = await pool.query(
    `SELECT status, COUNT(*)::int AS n FROM (SELECT status FROM app_feedback UNION ALL SELECT status FROM job_reports) x GROUP BY status`
  );
  const out = { new: 0, seen: 0, handled: 0, dismissed: 0 } as Record<(typeof STATUSES)[number], number>;
  for (const r of rows) out[r.status as (typeof STATUSES)[number]] = r.n;
  return out;
}
export const bannerLive = async () =>
  (await pool.query(
    `SELECT 1 FROM announcements WHERE id = 1 AND active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())`
  )).rowCount === 1;

const limitOf = (v: unknown, def = 50, max = 200) => Math.min(Math.max(parseInt(String(v ?? ''), 10) || def, 1), max);
const dateOf = (v: unknown) => {
  if (!v) return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
  return d;
};
const reasonOf = (v: unknown) => {
  const s = sanitizeText(String(v ?? '')).trim();
  if (!s) throw new SaasError(400, 'invalid_input', 'A reason is required.');
  return s.slice(0, 200);
};
const userId = (request: FastifyRequest) => {
  const id = (request.params as { id: string }).id;
  if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'Not found.');
  return id;
};
const reasonBody = { type: 'object', required: ['reason'], properties: { reason: { type: 'string', maxLength: 500 } } };

const JOB_COLS = `id::text, company, title, location, url, apply_url, ats_provider, status, is_flagged, hidden_reason,
  structured_metadata->>'hidden_note' AS hidden_note, posted_at, created_at, last_verified_at,
  length(coalesce(cleaned_description, raw_description, '')) AS description_chars`;

async function findJob(raw: string) {
  const key = String(raw).trim();
  const isId: boolean = isValidUuid(key);
  let where: string;
  let params: unknown[];
  if (isId) {
    [where, params] = ['id = $1', [key]];
  } else if (/^https?:\/\//i.test(key)) {
    [where, params] = ['job_fingerprint = $1 OR url = $2 OR apply_url = $2', [computeJobFingerprint(key), key]];
  } else {
    throw new SaasError(400, 'invalid_input', 'Give a job id (UUID) or its URL.');
  }
  const { rows } = await pool.query(`SELECT ${JOB_COLS} FROM jobs WHERE ${where} LIMIT 1`, params);
  if (!rows[0]) throw new SaasError(404, 'not_found', 'No such job.');
  const [reports, embedded] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS n FROM job_reports WHERE job_id = $1', [rows[0].id]),
    (await vectorReady()) ? pool.query('SELECT 1 FROM job_embeddings WHERE job_id = $1', [rows[0].id]) : { rowCount: null },
  ]);
  return { ...rows[0], reports: reports.rows[0].n, embedded: embedded.rowCount === null ? null : embedded.rowCount > 0 };
}

const HIDE_SQL = `structured_metadata = jsonb_set(jsonb_set(structured_metadata, '{hidden_reason}', '"admin"'), '{hidden_note}', to_jsonb($2::text))`;
const COMPANY_MATCH = `status = 'active' AND company_key(company) = company_key($1)`;

// One admin task at a time, so a double click cannot start the same run twice in this process (the run locks cover the rest).
// ponytail: per-process; the pg advisory locks inside each run are what stop a second process.
let taskRunning: string | null = null;

async function runTask(task: string, log: FastifyBaseLogger): Promise<Record<string, unknown>> {
  if (task === 'embed') return (await runEmbeddingLocked(log)) ?? { status: 'already_running' };
  if (task === 'digest') return (await runDigestLocked(log)) ?? { status: 'already_running' };
  return { status: await startMatchRun(geminiClient(undefined, log), log) }; // match: minutes long, continues in the background
}

// Whole-table counts over ~1.3M jobs take seconds (up to the statement timeout while the pipeline writes), so the overview
// never waits on them: it serves the last good value and refreshes in the background, at most every 5 min, and a failed count also
// waits 5 min (it used to retry after 10 s, so a count that always timed out ran a 10 s scan on every auto-refresh). null until the first count lands.
const SLOW_TTL_MS = 5 * 60_000;
const slowCache = new Map<string, { v: number | null; at: number; busy: boolean }>();
export const resetSlowCounts = () => slowCache.clear(); // tests
function slow(key: string, fn: () => Promise<number | null>): number | null {
  const c = slowCache.get(key) ?? { v: null, at: 0, busy: false };
  slowCache.set(key, c);
  if (!c.busy && Date.now() - c.at > SLOW_TTL_MS) {
    c.busy = true;
    fn().then((v) => { c.v = v; }).catch(() => {}).finally(() => { c.at = Date.now(); c.busy = false; });
  }
  return c.v;
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/v1/admin/overview', async (request, reply) => {
    await requireAdmin(request);
    const count = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].n as number;
    const vector = await vectorReady();
    const [users, d1, d7, plans, quarters, ai, jobs, inactive, visible, embedded, needed, reports, banner] = await Promise.all([
      count('SELECT COUNT(*)::int AS n FROM users WHERE deleted_at IS NULL'),
      count(`SELECT COUNT(*)::int AS n FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '24 hours'`),
      count(`SELECT COUNT(*)::int AS n FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '7 days'`),
      // The plan each user's current subscription row grants, as getSubscription() decides it (status rules of billing.ts).
      pool.query(
        `WITH cur AS (
           SELECT DISTINCT ON (s.user_id) s.plan, s.status, s.current_period_end AS e
           FROM subscriptions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL
           WHERE s.status <> 'created' ORDER BY s.user_id, s.status IN ('active', 'past_due') DESC, s.updated_at DESC)
         SELECT 'pro' AS plan, COUNT(*)::int AS n FROM cur
         WHERE e > CASE WHEN status = 'past_due' THEN now() - interval '3 days' ELSE now() END AND status <> 'created'
         GROUP BY 1`
      ),
      // ponytail: calendar month of period_start; paid periods are anchored on the billing day, so this is approximate.
      count(`SELECT COALESCE(SUM(quarters), 0)::int AS n FROM ai_credits_used WHERE period_start >= date_trunc('month', now())`),
      pool.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'ok')::int AS ok,
                COALESCE(SUM(cost_usd), 0)::float AS cost_usd FROM ai_requests WHERE created_at >= ${DAY_START}`
      ),
      slow('jobs', () => count('SELECT COUNT(*)::int AS n FROM jobs')),
      // `status = 'active'` has no index (0073 dropped it) and seq-scanned the whole heap (~15 s, past the timeout, so it showed 0):
      // count the few non-active rows instead (partial index idx_jobs_not_active, migration 0092) and subtract.
      slow('inactive', () => count(`SELECT COUNT(*)::int AS n FROM jobs WHERE status IS DISTINCT FROM 'active'`)),
      slow('visible', () => count(`SELECT COUNT(*)::int AS n FROM jobs WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL`)),
      vector ? slow('embedded', () => count('SELECT COUNT(*)::int AS n FROM job_embeddings')) : null,
      vector
        ? slow('needed', async () => {
            const params: unknown[] = [];
            const scope = await countryScope((v) => `$${params.push(v)}`);
            return count(
              `SELECT COUNT(*)::int AS n FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id
               WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${scope} AND e.job_id IS NULL`, params
            );
          })
        : null,
      reportCounts(),
      pool.query(
        `SELECT id, text, severity, active, starts_at, ends_at FROM announcements WHERE id = 1`
      ),
    ]);
    // basic: always 0, for admin web builds before 0067 that still print it.
    const byPlan = { free: 0, basic: 0, pro: 0, ...Object.fromEntries(plans.rows.map((r) => [r.plan, r.n])) } as Record<string, number>;
    byPlan.free = Math.max(0, users - byPlan.pro);
    reply.header('Cache-Control', 'no-store');
    return {
      users: { total: users, signups_24h: d1, signups_7d: d7, by_plan: byPlan },
      active_passes: byPlan.pro,
      credits_used_this_month: quarters / 4,
      ai_requests_today: ai.rows[0],
      jobs: { total: jobs, active: jobs != null && inactive != null ? jobs - inactive : null, visible }, // null: not counted yet
      embeddings: { enabled: vector, done: embedded, needed },
      reports_unread: reports.new,
      reports,
      announcement: banner.rows[0]
        ? { text: banner.rows[0].text, severity: banner.rows[0].severity, active: banner.rows[0].active, live: await bannerLive(), starts_at: banner.rows[0].starts_at, ends_at: banner.rows[0].ends_at }
        : null,
    };
  });

  app.get('/v1/admin/users', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as { q?: string; limit?: string; before?: string; plan?: string; sort?: string; dir?: string; offset?: string };
    const needle = (q.q ?? '').trim().toLowerCase();
    // 'basic' (admin web builds before 0067) is read as 'pro'.
    if (q.plan !== undefined && !['free', 'basic', 'pro'].includes(q.plan)) throw new SaasError(400, 'invalid_input', '`plan` must be free or pro.');
    const plan = q.plan === 'basic' ? 'pro' : q.plan;
    const sortCol = ({ last_seen: 'ss.last_seen', sessions_1d: 'ss.sessions_1d', sessions_7d: 'ss.sessions_7d' } as Record<string, string>)[q.sort ?? ''] ?? 'u.created_at';
    const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
    // The plan filter reads the user's current subscription the way the overview does.
    const { rows } = await pool.query(
      `WITH cur AS (
         SELECT DISTINCT ON (s.user_id) s.user_id, 'pro' AS plan
         FROM subscriptions s WHERE s.status <> 'created'
           AND s.current_period_end > CASE WHEN s.status = 'past_due' THEN now() - interval '3 days' ELSE now() END
         ORDER BY s.user_id, s.status IN ('active', 'past_due') DESC, s.updated_at DESC)
       SELECT u.id, u.email, u.name, u.email_verified, u.sign_in_method, u.signup_source, u.signup_medium, u.signup_campaign, u.signup_landing, u.created_at, COALESCE(cur.plan, 'free') AS plan,
              ss.last_seen, COALESCE(ss.sessions_1d, 0) AS sessions_1d, COALESCE(ss.sessions_7d, 0) AS sessions_7d
       FROM users u LEFT JOIN cur ON cur.user_id = u.id
       LEFT JOIN LATERAL (SELECT max(last_seen_at) AS last_seen,
              count(*) FILTER (WHERE last_seen_at > now() - interval '1 day')::int AS sessions_1d,
              count(*) FILTER (WHERE last_seen_at > now() - interval '7 days')::int AS sessions_7d
            FROM sessions WHERE user_id = u.id) ss ON true
       WHERE u.deleted_at IS NULL AND ($1 = '' OR u.email LIKE $2) AND ($3::timestamptz IS NULL OR u.created_at < $3)
         AND ($5::text IS NULL OR COALESCE(cur.plan, 'free') = $5)
       ORDER BY ${sortCol} ${dir} NULLS LAST, u.created_at DESC, u.id LIMIT $4 OFFSET $6`,
      [needle, `%${escapeLike(needle)}%`, dateOf(q.before), limitOf(q.limit), plan ?? null, Math.max(parseInt(q.offset ?? '', 10) || 0, 0)]
    );
    reply.header('Cache-Control', 'no-store');
    return { items: rows };
  });

  app.get('/v1/admin/users/:id', async (request, reply) => {
    await requireAdmin(request);
    const id = userId(request);
    const { rows } = await pool.query(
      `SELECT id, email, name, email_verified, sign_in_method, signup_source, signup_medium, signup_campaign, signup_landing, created_at, deleted_at FROM users WHERE id = $1`, [id]
    );
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such user.');
    const account = await accountFor(id);
    const [subscription, usage, resumes, sessions, profile, recent, invoices, bonus, passes, tokens30, rankState, rankCountries] = await Promise.all([
      getSubscription(id),
      getUsage(id, account),
      pool.query('SELECT COUNT(*)::int AS n FROM resumes WHERE user_id = $1', [id]),
      pool.query('SELECT MAX(created_at) AS last_sign_in, MAX(last_seen_at) AS last_seen FROM sessions WHERE user_id = $1', [id]),
      pool.query('SELECT updated_at FROM user_profiles WHERE user_id = $1', [id]),
      pool.query(
        `SELECT feature, model, credits, credits_q, status, cost_usd::float AS cost_usd, tokens_in, tokens_out, thought_tokens, latency_ms, attempts,
                models_tried, error_code, created_at FROM ai_requests
         WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]
      ),
      pool.query(
        `SELECT id, provider, amount::float AS amount, currency, status, issued_at FROM invoices
         WHERE user_id = $1 ORDER BY issued_at DESC LIMIT 20`, [id]
      ),
      pool.query(
        `SELECT quarters, used_quarters, reason, expires_at FROM ai_bonus_credits WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`, [id]
      ),
      pool.query(
        // pass_source: a pass a referral redemption created is 'referral' (both use the 'admin' provider), any other is 'admin_grant'.
        `SELECT s.id, s.plan, s.current_period_end,
                CASE WHEN EXISTS (SELECT 1 FROM referral_redemptions rr WHERE rr.subscription_id = s.id) THEN 'referral' ELSE 'admin_grant' END AS pass_source
         FROM subscriptions s
         WHERE s.user_id = $1 AND s.provider = 'admin' AND s.status = 'active' AND s.current_period_end > now() ORDER BY s.current_period_end DESC`, [id]
      ),
      pool.query(
        `SELECT COALESCE(SUM(tokens_in), 0)::float AS tokens_in, COALESCE(SUM(tokens_out), 0)::float AS tokens_out,
                COALESCE(SUM(thought_tokens), 0)::float AS thought_tokens, COUNT(*)::int AS requests
         FROM ai_requests WHERE user_id = $1 AND created_at > now() - interval '30 days'`, [id]
      ),
      // Rank all: the user's stored list (docs/RANKING.md) and each extra country they asked for.
      pool.query(
        `SELECT s.state, s.version, s.scanned, s.total_estimate, s.started_at, s.finished_at, s.attempts, s.error, s.last_seen_at,
                (s.built_hash IS NOT DISTINCT FROM s.profile_hash) AS current,
                (SELECT count(*)::int FROM user_rank_scores r WHERE r.user_id = s.user_id AND r.version = s.version) AS ranked
         FROM user_rank_state s WHERE s.user_id = $1`, [id]
      ),
      pool.query(
        `SELECT c.country, c.state, c.scanned, c.total_estimate, c.attempts, c.created_at, c.started_at, c.finished_at, c.error,
                (SELECT count(*)::int FROM user_rank_scores r WHERE r.user_id = c.user_id AND r.version = -c.id) AS ranked
         FROM user_rank_country c WHERE c.user_id = $1 ORDER BY c.created_at`, [id]
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return {
      user: { ...rows[0], is_admin: adminEmails().includes(rows[0].email) },
      // provider 'admin' = a pass: from a referral redemption, an admin grant, or (an expired one no longer listed) 'other'
      subscription: (subscription.provider as string | null) === 'admin' ? { ...subscription, pass_source: passes.rows[0]?.pass_source ?? 'other' } : subscription,
      usage,
      resumes: resumes.rows[0].n,
      last_sign_in: sessions.rows[0].last_sign_in, last_seen: sessions.rows[0].last_seen,
      profile: { exists: profile.rowCount === 1, updated_at: profile.rows[0]?.updated_at ?? null },
      recent_ai_requests: recent.rows.map((r) => ({ ...r, feature_label: featureLabel(r.feature) })), tokens_30d: tokens30.rows[0], invoices: invoices.rows, bonus_credits: bonus.rows, admin_passes: passes.rows,
      ranking: { list: rankState.rows[0] ?? null, countries: rankCountries.rows },
    };
  });

  app.post('/v1/admin/users/:id/credits', {
    schema: {
      body: {
        type: 'object', required: ['amount', 'reason'],
        properties: { amount: { type: 'number', exclusiveMinimum: 0, maximum: 100_000 }, reason: { type: 'string', maxLength: 500 }, days: { type: 'integer', minimum: 1, maximum: 3650 } },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const id = userId(request);
    const b = request.body as { amount: number; reason: string; days?: number };
    if (!Number.isInteger(b.amount * 4)) throw new SaasError(400, 'invalid_input', 'Credits come in multiples of 0.25.');
    const reason = reasonOf(b.reason);
    const days = b.days ?? 365;
    const { rows } = await pool.query(
      `INSERT INTO ai_bonus_credits (user_id, quarters, reason, expires_at)
       SELECT u.id, $2::int, $3, now() + make_interval(days => $4::int) FROM users u WHERE u.id = $1 AND u.deleted_at IS NULL
       RETURNING id, expires_at`,
      [id, b.amount * 4, `admin: ${reason}`, days]
    );
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such user.');
    await audit(admin, 'grant_credits', id, { amount: b.amount, reason, days });
    return { ok: true, usage: await getUsage(id) };
  });

  // A pass without payment is a subscriptions row from provider 'admin': a one-time (once) active row that ends at
  // current_period_end, so getSubscription() and every credit/plan rule treat it like a paid pass. reconcile and
  // cancelAllForUser never call a provider for it (provider <> 'razorpay', once).
  app.post('/v1/admin/users/:id/pass', {
    schema: {
      body: {
        type: 'object', required: ['days'],
        // plan: optional, always granted as Pro (the one plan; 'basic' and 'plus' are accepted from older admin builds).
        properties: { plan: { type: 'string', enum: ['basic', 'pro', 'plus'] }, days: { type: 'integer', minimum: 1, maximum: 3650 } },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const id = userId(request);
    const b = request.body as { days: number; plan?: string };
    const plan: PaidPlan = 'pro';
    const { rows: u } = await pool.query('SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!u[0]) throw new SaasError(404, 'not_found', 'No such user.');
    const { extended } = await grantAdminPass(pool, id, b.days, 'admin', plan);
    await audit(admin, 'grant_pass', id, { plan, days: b.days, extended });
    return { ok: true, subscription: await getSubscription(id) };
  });

  app.delete('/v1/admin/users/:id', {
    schema: { body: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'string', maxLength: 320 } } } },
  }, async (request, reply) => {
    const admin = await requireAdmin(request);
    const id = userId(request);
    const { rows } = await pool.query('SELECT id, email FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such user.');
    const { email } = rows[0];
    if (String((request.body as { confirm: string }).confirm).trim().toLowerCase() !== email) {
      throw new SaasError(400, 'invalid_input', 'Type the user’s email exactly to confirm.');
    }
    if (adminEmails().includes(email)) throw new SaasError(400, 'invalid_input', 'An admin account cannot be deleted from here.');
    await deleteAccount(rows[0], request.log);
    await audit(admin, 'delete_user', id, { email });
    return reply.status(204).send();
  });

  app.get('/v1/admin/jobs/:id', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    return { job: await findJob(decodeURIComponent((request.params as { id: string }).id)) };
  });

  const jobId = (request: FastifyRequest) => {
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'No such job.');
    return id;
  };

  app.post('/v1/admin/jobs/:id/hide', { schema: { body: reasonBody } }, async (request) => {
    const admin = await requireAdmin(request);
    const id = jobId(request);
    const reason = reasonOf((request.body as { reason: string }).reason);
    const r = await pool.query(`UPDATE jobs SET ${HIDE_SQL} WHERE id = $1`, [id, reason]);
    if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such job.');
    await audit(admin, 'hide_job', id, { reason });
    return { ok: true, job: await findJob(id) };
  });

  app.post('/v1/admin/jobs/:id/unhide', async (request) => {
    const admin = await requireAdmin(request);
    const id = jobId(request);
    const r = await pool.query(`UPDATE jobs SET structured_metadata = structured_metadata - 'hidden_reason' - 'hidden_note' WHERE id = $1`, [id]);
    if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such job.');
    await audit(admin, 'unhide_job', id);
    return { ok: true, job: await findJob(id) };
  });

  app.delete('/v1/admin/jobs/:id', async (request, reply) => {
    const admin = await requireAdmin(request);
    const id = jobId(request);
    const r = await pool.query('DELETE FROM jobs WHERE id = $1 RETURNING company, title, url', [id]);
    if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such job.');
    await audit(admin, 'delete_job', id, r.rows[0]);
    return reply.status(204).send();
  });

  // Bulk hide of one company's active postings. dry_run only counts (and samples), so the page can preview.
  app.post('/v1/admin/companies/hide', {
    schema: {
      body: {
        type: 'object', required: ['company', 'reason'],
        properties: { company: { type: 'string', minLength: 1, maxLength: 200 }, reason: { type: 'string', maxLength: 500 }, dry_run: { type: 'boolean' } },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as { company: string; reason: string; dry_run?: boolean };
    const reason = reasonOf(b.reason);
    const where = `${COMPANY_MATCH} AND hidden_reason IS NULL`;
    if (b.dry_run) {
      const [n, sample] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS n FROM jobs WHERE ${where}`, [b.company]),
        pool.query(`SELECT id::text, title FROM jobs WHERE ${where} ORDER BY created_at DESC LIMIT 5`, [b.company]),
      ]);
      return { dry_run: true, count: n.rows[0].n, sample: sample.rows };
    }
    const r = await pool.query(`UPDATE jobs SET ${HIDE_SQL} WHERE ${where}`, [b.company, reason]);
    await audit(admin, 'hide_company', b.company, { reason, count: r.rowCount });
    return { dry_run: false, count: r.rowCount };
  });

  // Undo for a bulk hide: only the postings hidden by an admin.
  app.post('/v1/admin/companies/unhide', {
    schema: { body: { type: 'object', required: ['company'], properties: { company: { type: 'string', minLength: 1, maxLength: 200 } } } },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const { company } = request.body as { company: string };
    const r = await pool.query(
      `UPDATE jobs SET structured_metadata = structured_metadata - 'hidden_reason' - 'hidden_note'
       WHERE ${COMPANY_MATCH} AND hidden_reason = 'admin'`, [company]
    );
    await audit(admin, 'unhide_company', company, { count: r.rowCount });
    return { count: r.rowCount };
  });

  // The ops dashboard's numbers (host load, AI usage, pipeline) for the System tab. ops-api's /local/* needs its shared token;
  // the token stays server side. Not configured (no OPS_URL/OPS_TOKEN) means the tab says so instead of failing.
  app.get('/v1/admin/system', async (request) => {
    await requireAdmin(request);
    const base = process.env.OPS_URL, token = process.env.OPS_TOKEN;
    if (!base || !token) return { configured: false };
    const get = (path: string) => fetch(`${base}${path}`, { headers: { 'x-ops-token': token }, signal: AbortSignal.timeout(4000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [host, ai, pipeline, supervisor] = await Promise.all([get('/local/host'), get('/local/ai-usage'), get('/local/pipeline'), get('/local/supervisor')]);
    return { configured: true, host, ai, pipeline, supervisor };
  });

  app.get('/v1/admin/payments', async (request, reply) => {
    await requireAdmin(request);
    const limit = limitOf((request.query as { limit?: string }).limit, 50, 200);
    const [invoices, subscriptions] = await Promise.all([
      pool.query(
        `SELECT i.id, u.email, i.provider, i.amount::float AS amount, i.currency, i.status, i.url, i.issued_at
         FROM invoices i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.issued_at DESC LIMIT $1`, [limit]
      ),
      pool.query(
        `SELECT s.id, u.email, s.provider, s.plan, s.status, s.interval, s.currency, s.amount, s.once, s.cancel_at_period_end,
                s.current_period_end, s.created_at
         FROM subscriptions s LEFT JOIN users u ON u.id = s.user_id WHERE s.status <> 'created'
         ORDER BY s.updated_at DESC LIMIT $1`, [limit]
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { invoices: invoices.rows, subscriptions: subscriptions.rows };
  });

  app.post('/v1/admin/run/:task', async (request, reply) => {
    const admin = await requireAdmin(request);
    const task = (request.params as { task: string }).task;
    if (!['embed', 'match', 'digest'].includes(task)) throw new SaasError(404, 'not_found', 'Unknown task.');
    if (taskRunning) throw new SaasError(409, 'conflict', `The ${taskRunning} task is still running.`);
    taskRunning = task;
    const started = Date.now();
    try {
      const summary = await runTask(task, request.log);
      await audit(admin, `run_${task}`, task, { summary });
      return { task, ms: Date.now() - started, summary };
    } finally {
      taskRunning = null;
    }
  });

  app.get('/v1/admin/audit', async (request, reply) => {
    await requireAdmin(request);
    const { rows } = await pool.query(
      'SELECT id::text, admin_email, action, target, detail, created_at FROM admin_audit ORDER BY admin_audit.id DESC LIMIT $1',
      [limitOf((request.query as { limit?: string }).limit, 100, 500)]
    );
    reply.header('Cache-Control', 'no-store');
    return { items: rows };
  });
}
