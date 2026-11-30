import type { FastifyInstance } from 'fastify';
import { isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { audit, bannerLive, reportCounts, requireAdmin } from './admin';
import { SaasError } from './session';
import { readFileDecrypted } from './storage';

/**
 * More of the owner's area (same access rules as admin.ts, proxy only): report triage, the site banner, and a user's
 * activity timeline. Everything here is metadata; resume text, drafts and email bodies are never read.
 */

// ---------- report triage ----------
const STATUS = ['new', 'seen', 'handled', 'dismissed'];
const TYPES = ['bug', 'job', 'idea', 'other', 'job_report'];
const TABLE: Record<string, string> = { feedback: 'app_feedback', job_report: 'job_reports' };
const sourceOf = (v: unknown) => {
  if (typeof v !== 'string' || !TABLE[v]) throw new SaasError(404, 'not_found', 'No such report.');
  return v;
};
const uuidOf = (v: unknown) => {
  if (!isValidUuid(v)) throw new SaasError(404, 'not_found', 'No such report.');
  return v;
};
const dateParam = (v: unknown, name: string) => {
  if (v === undefined || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new SaasError(400, 'invalid_input', `\`${name}\` must be an ISO date.`);
  return d;
};
const noteOf = (v: unknown) => sanitizeText(String(v ?? '')).slice(0, 2000);

/** SET list for a status change: handled/dismissed record who and when, any other status clears them. */
const STATUS_SET = `status = COALESCE($1::text, status),
  handled_by = CASE WHEN $1::text IS NULL THEN handled_by WHEN $1 IN ('handled', 'dismissed') THEN $2::text END,
  handled_at = CASE WHEN $1::text IS NULL THEN handled_at WHEN $1 IN ('handled', 'dismissed') THEN now() END`;

// ---------- banner ----------
export const hrefOk = (h: string) => /^\/(?![/\\])\S*$/.test(h) || (() => { try { return new URL(h).protocol === 'https:' && !/\s/.test(h); } catch { return false; } })();
const oneLine = (v: unknown) => sanitizeText(String(v ?? '')).replace(/\s+/g, ' ');

// ---------- activity ----------
const ACTIVITY_TYPES = ['account', 'signin', 'resume', 'ai', 'draft', 'pipeline', 'payment', 'referral', 'email', 'report', 'admin', 'event'] as const;
const C = `COLLATE "C"`;
// One bounded branch per type: at, k (stable unique key), type, title, meta. Each takes the newest $3 rows at or before the cursor.
const branch = (type: string, from: string, atCol: string, keyExpr: string, title: string, meta: string, where: string) =>
  `(SELECT _at AS at, _k AS k, '${type}' AS type, ${title} AS title, ${meta} AS meta FROM (SELECT ${atCol} AS _at, ${keyExpr} AS _k, * FROM ${from}) t
    WHERE ${where} AND ($2::timestamptz IS NULL OR _at <= $2::timestamptz) ORDER BY _at DESC, _k ${C} DESC LIMIT $3)`;
const BRANCHES: Record<(typeof ACTIVITY_TYPES)[number], string> = {
  account: branch('account', 'users', 'created_at', `'account:' || id`, `'Account created'`, `jsonb_build_object('method', sign_in_method)`, 'id = $1'),
  signin: branch('signin', 'sessions', 'created_at', `'signin:' || left(id, 16)`, `'Signed in'`, `jsonb_build_object('browser', left(user_agent, 100))`, 'user_id = $1'),
  resume: branch('resume', 'resumes', 'created_at', `'resume:' || id`, `CASE WHEN data IS NULL THEN 'Resume uploaded' ELSE 'Resume uploaded and structured' END`,
    `jsonb_build_object('type', content_type, 'bytes', size, 'primary', is_primary)`, 'user_id = $1'),
  ai: branch('ai', 'ai_requests', 'created_at', `'ai:' || id`, `'AI request: ' || CASE feature WHEN 'background_match' THEN 'job ranking (background)' WHEN 'embed' THEN 'embeddings' ELSE feature END`,
    `jsonb_build_object('feature', feature, 'credits', COALESCE(credits_q::float / 4, CASE WHEN status <> 'ok' THEN 0 WHEN feature = 'ai_tailor' THEN 1.0 WHEN feature IN ('ai_evaluate', 'ai_drafts', 'ai_resume_import') THEN 0.5 WHEN feature IN ('draft_answer', 'autofill_map') THEN 0.25 ELSE 0 END)::float, 'status', status, 'ok', status = 'ok')`, 'user_id = $1'),
  draft: `(SELECT at, k, 'draft' AS type, title, meta FROM (
      SELECT created_at AS at, 'doc:' || id AS k, 'Document generated: ' || kind AS title, jsonb_build_object('kind', kind, 'bytes', size) AS meta FROM documents WHERE user_id = $1
      UNION ALL
      SELECT saved_at, 'draft:' || left(key_hash, 16), 'Draft saved: ' || kind, jsonb_build_object('kind', kind) FROM user_drafts WHERE user_id = $1) d
    WHERE ($2::timestamptz IS NULL OR at <= $2::timestamptz) ORDER BY at DESC, k ${C} DESC LIMIT $3)`,
  pipeline: `(SELECT at, k, 'pipeline' AS type, CASE WHEN updated_at = created_at THEN 'Pipeline: added as ' ELSE 'Pipeline: now ' END || status AS title,
      jsonb_build_object('status', status, 'source', COALESCE(source, 'unknown'), 'company', company, 'job', jtitle, 'job_id', job_id) AS meta
    FROM (SELECT p.updated_at AS at, 'pipeline:' || p.id AS k, p.updated_at, p.created_at, p.status, p.source, p.job_id, j.company, j.title AS jtitle
          FROM user_pipeline p LEFT JOIN jobs j ON j.id = p.job_id WHERE p.user_id = $1) t
    WHERE ($2::timestamptz IS NULL OR at <= $2::timestamptz) ORDER BY at DESC, k ${C} DESC LIMIT $3)`,
  payment: `(SELECT at, k, 'payment' AS type, title, meta FROM (
      SELECT issued_at AS at, 'invoice:' || id AS k, 'Invoice ' || status AS title, jsonb_build_object('provider', provider, 'amount', amount::float, 'currency', currency, 'status', status) AS meta
        FROM invoices WHERE user_id = $1
      UNION ALL
      SELECT created_at, 'sub:' || id, 'Subscription ' || plan || ' (' || status || ')', jsonb_build_object('provider', provider, 'plan', plan, 'status', status, 'interval', interval)
        FROM subscriptions WHERE user_id = $1 AND status <> 'created' AND provider <> 'admin') p
    WHERE ($2::timestamptz IS NULL OR at <= $2::timestamptz) ORDER BY at DESC, k ${C} DESC LIMIT $3)`,
  referral: `(SELECT at, k, 'referral' AS type, 'Referral redeemed' AS title, jsonb_build_object('code', code, 'kind', kind, 'reward', reward_status) AS meta
    FROM (SELECT r.redeemed_at AS at, 'referral:' || r.link_id AS k, l.code, l.kind, r.reward_status FROM referral_redemptions r JOIN referral_links l ON l.id = r.link_id WHERE r.user_id = $1) t
    WHERE ($2::timestamptz IS NULL OR at <= $2::timestamptz) ORDER BY at DESC, k ${C} DESC LIMIT $3)`,
  email: branch('email', 'email_log', 'sent_at', `'email:' || id`, `'Email: ' || campaign`,
    `jsonb_build_object('campaign', campaign, 'status', status, 'opened_at', opened_at, 'clicked_at', clicked_at)`, 'user_id = $1'),
  report: branch('report', 'app_feedback', 'created_at', `'report:' || id`, `'Report filed: ' || kind`,
    `jsonb_build_object('kind', kind, 'status', status, 'job_id', job_id)`, 'user_id = $1'),
  event: branch('event', 'product_events', 'at', `'event:' || id`,
    `CASE WHEN name = 'search' THEN 'Search' || COALESCE(': ' || (props->>'query'), ': ' || (props->>'q'), '')
          WHEN name IN ('job_view', 'apply_click') THEN (CASE name WHEN 'job_view' THEN 'Job view' ELSE 'Apply click' END) || ': ' || COALESCE((SELECT left(j.title, 80) || ' · ' || j.company FROM jobs j WHERE j.id = CASE WHEN props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN (props->>'job_id')::uuid END), CASE WHEN props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN 'job removed' ELSE 'job not recorded' END)
          WHEN name = 'api_error' THEN 'API error: ' || COALESCE(route, '') || ' (' || COALESCE(status::text, '') || ')'
          ELSE 'Event: ' || name END`,
    `jsonb_build_object('name', name, 'route', route, 'status', status, 'job_id', CASE WHEN props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN props->>'job_id' END)`, 'user_id = $1'),
  admin: branch('admin', 'admin_audit', 'created_at', `'admin:' || id`, `'Admin: ' || action`,
    `jsonb_build_object('action', action, 'by', admin_email, 'detail', detail)`, 'target = $1::text'),
};
export const ACTIVITY_SQL = (types: readonly string[]) =>
  `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, k, type, title, meta
   FROM (${types.map((t) => BRANCHES[t as (typeof ACTIVITY_TYPES)[number]]).join(' UNION ALL ')}) x
   WHERE ($2::timestamptz IS NULL OR (at, k ${C}) < ($2::timestamptz, $4::text ${C}))
   ORDER BY at DESC, k ${C} DESC LIMIT $3`;

export async function adminOpsRoutes(app: FastifyInstance) {
  // ---- reports
  app.get('/v1/admin/reports', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as { limit?: string; before?: string; status?: string; type?: string; from?: string; to?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200);
    if (q.status && !STATUS.includes(q.status)) throw new SaasError(400, 'invalid_input', '`status` must be new, seen, handled or dismissed.');
    if (q.type && !TYPES.includes(q.type)) throw new SaasError(400, 'invalid_input', '`type` must be bug, job, idea, other or job_report.');
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT 'feedback' AS source, f.id::text, f.created_at, f.kind AS type, f.kind AS kind_or_reason, f.message, f.page_url,
                f.job_id, f.user_id::text, u.email AS user_email, f.status, f.admin_note, f.handled_by, f.handled_at
         FROM app_feedback f LEFT JOIN users u ON u.id = f.user_id
         UNION ALL
         SELECT 'job_report', r.id::text, r.created_at, 'job_report', r.reason, r.details, NULL, r.job_id, NULL, NULL,
                r.status, r.admin_note, r.handled_by, r.handled_at
         FROM job_reports r
       ) x
       WHERE ($1::timestamptz IS NULL OR x.created_at < $1) AND ($3::text IS NULL OR x.status = $3) AND ($4::text IS NULL OR x.type = $4)
         AND ($5::timestamptz IS NULL OR x.created_at >= $5) AND ($6::timestamptz IS NULL OR x.created_at < $6)
       ORDER BY x.created_at DESC LIMIT $2`,
      [dateParam(q.before, 'before'), limit, q.status ?? null, q.type ?? null, dateParam(q.from, 'from'), dateParam(q.to, 'to')]
    );
    const ids = [...new Set(rows.map((r) => r.job_id).filter(Boolean))];
    const { rows: jobs } = ids.length
      ? await pool.query(`SELECT id::text, title, company, COALESCE(apply_url, url) AS url, hidden_reason IS NOT NULL AS hidden FROM jobs WHERE id = ANY($1::uuid[])`, [ids])
      : { rows: [] };
    const byId = new Map(jobs.map((j) => [j.id, j]));
    reply.header('Cache-Control', 'no-store');
    return { items: rows.map(({ job_id, ...r }) => ({ ...r, job: (job_id && byId.get(job_id)) || null })), counts: await reportCounts() };
  });

  app.patch('/v1/admin/reports/:source/:id', {
    schema: { body: { type: 'object', properties: { status: { type: 'string', enum: STATUS }, note: { type: 'string', maxLength: 2000 } } } },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const p = request.params as { source: string; id: string };
    const table = TABLE[sourceOf(p.source)], id = uuidOf(p.id);
    const b = request.body as { status?: string; note?: string };
    if (b.status === undefined && b.note === undefined) throw new SaasError(400, 'invalid_input', 'Give a status or a note.');
    const note = b.note === undefined ? null : noteOf(b.note);
    const { rows } = await pool.query(
      `UPDATE ${table} SET ${STATUS_SET}, admin_note = CASE WHEN $3::boolean THEN NULLIF($4, '') ELSE admin_note END
       WHERE id = $5 RETURNING id::text, status, admin_note, handled_by, handled_at`,
      [b.status ?? null, admin.email, b.note !== undefined, note, id]
    );
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such report.');
    await audit(admin, 'report_update', `${p.source}:${id}`, { ...(b.status ? { status: b.status } : {}), ...(b.note !== undefined ? { note_chars: note!.length } : {}) });
    return { ok: true, report: rows[0], counts: await reportCounts() };
  });

  app.post('/v1/admin/reports/bulk', {
    schema: {
      body: {
        type: 'object', required: ['items', 'status'],
        properties: {
          status: { type: 'string', enum: STATUS },
          items: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', required: ['source', 'id'], properties: { source: { type: 'string' }, id: { type: 'string' } } } },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as { status: string; items: { source: string; id: string }[] };
    let changed = 0;
    for (const source of Object.keys(TABLE)) {
      const ids = b.items.filter((i) => i.source === source).map((i) => uuidOf(i.id));
      if (!ids.length) continue;
      const r = await pool.query(`UPDATE ${TABLE[source]} SET ${STATUS_SET} WHERE id = ANY($3::uuid[])`, [b.status, admin.email, ids]);
      changed += r.rowCount ?? 0;
    }
    if (b.items.some((i) => !TABLE[i.source])) throw new SaasError(400, 'invalid_input', 'Unknown report source.');
    await audit(admin, 'reports_bulk', null, { status: b.status, count: changed });
    return { ok: true, changed, counts: await reportCounts() };
  });

  // The Reports tab's "mark all seen": every new report becomes seen (it does not touch handled or dismissed).
  app.post('/v1/admin/reports/seen', async (request) => {
    const admin = await requireAdmin(request);
    const r = await Promise.all(['app_feedback', 'job_reports'].map((t) => pool.query(`UPDATE ${t} SET status = 'seen' WHERE status = 'new'`)));
    const count = r.reduce((n, x) => n + (x.rowCount ?? 0), 0);
    await audit(admin, 'reports_seen', null, { count });
    return { ok: true, count, counts: await reportCounts() };
  });

  // ---- banner
  // Public: the live banner or null, nothing else. 30 s cache, so a change shows within half a minute.
  app.get('/v1/announcement', async (_request, reply) => {
    const { rows } = await pool.query(
      `SELECT rev::text AS id, text, link_href, link_label, severity FROM announcements
       WHERE id = 1 AND active AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())`
    );
    reply.header('Cache-Control', 'public, max-age=30').type('application/json');
    const r = rows[0];
    return reply.send(JSON.stringify(r ? { id: r.id, text: r.text, severity: r.severity, link: r.link_href ? { href: r.link_href, label: r.link_label || 'Learn more' } : null } : null));
  });

  app.get('/v1/admin/announcement', async (request, reply) => {
    await requireAdmin(request);
    const { rows } = await pool.query(
      `SELECT rev::text AS id, text, link_href, link_label, severity, starts_at, ends_at, active, updated_by, updated_at FROM announcements WHERE id = 1`
    );
    reply.header('Cache-Control', 'no-store');
    return { announcement: rows[0] ?? null, live: rows[0] ? await bannerLive() : false };
  });

  app.put('/v1/admin/announcement', {
    schema: {
      body: {
        type: 'object', required: ['text'],
        properties: {
          text: { type: 'string', maxLength: 600 }, severity: { type: 'string', enum: ['info', 'warning'] },
          link_href: { type: ['string', 'null'], maxLength: 500 }, link_label: { type: ['string', 'null'], maxLength: 100 },
          starts_at: { type: ['string', 'null'] }, ends_at: { type: ['string', 'null'] }, active: { type: 'boolean' },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as { text: string; severity?: string; link_href?: string | null; link_label?: string | null; starts_at?: string | null; ends_at?: string | null; active?: boolean };
    const text = oneLine(b.text);
    if (!text || text.length > 200) throw new SaasError(400, 'invalid_input', 'The text must be 1 to 200 characters.');
    const href = oneLine(b.link_href) || null;
    if (href && !hrefOk(href)) throw new SaasError(400, 'invalid_input', 'The link must be a path like /pricing or an https:// URL.');
    const label = href ? oneLine(b.link_label).slice(0, 40) || 'Learn more' : null;
    const starts = dateParam(b.starts_at ?? undefined, 'starts_at'), ends = dateParam(b.ends_at ?? undefined, 'ends_at');
    if (starts && ends && ends <= starts) throw new SaasError(400, 'invalid_input', 'The end must be after the start.');
    const active = b.active ?? true, severity = b.severity ?? 'info';
    await pool.query(
      `INSERT INTO announcements (id, rev, text, link_href, link_label, severity, starts_at, ends_at, active, updated_by)
       VALUES (1, nextval('announcement_rev_seq'), $1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET rev = EXCLUDED.rev, text = EXCLUDED.text, link_href = EXCLUDED.link_href, link_label = EXCLUDED.link_label,
         severity = EXCLUDED.severity, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, active = EXCLUDED.active,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [text, href, label, severity, starts, ends, active, admin.email]
    );
    await audit(admin, 'announcement_set', null, { text, severity, link: href, active, starts_at: starts, ends_at: ends });
    return { ok: true, live: await bannerLive() };
  });

  app.delete('/v1/admin/announcement', async (request, reply) => {
    const admin = await requireAdmin(request);
    const r = await pool.query('DELETE FROM announcements WHERE id = 1');
    await audit(admin, 'announcement_clear', null, { existed: r.rowCount === 1 });
    return reply.status(204).send();
  });

  // ---- activity timeline
  app.get('/v1/admin/users/:id/activity', async (request, reply) => {
    await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'Not found.');
    const q = request.query as { before?: string; types?: string; limit?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 100);
    const types = q.types ? q.types.split(',').map((t) => t.trim()).filter(Boolean) : [...ACTIVITY_TYPES];
    if (!types.length || types.some((t) => !(ACTIVITY_TYPES as readonly string[]).includes(t))) throw new SaasError(400, 'invalid_input', `\`types\` must be a list of: ${ACTIVITY_TYPES.join(', ')}.`);
    let ts: string | null = null, key: string | null = null;
    if (q.before) {
      const bar = q.before.indexOf('|');
      ts = bar < 0 ? q.before : q.before.slice(0, bar);
      key = bar < 0 ? '\uffff' : q.before.slice(bar + 1).slice(0, 200);
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(ts)) throw new SaasError(400, 'invalid_input', '`before` is the `next` value of the previous page.');
    }
    const exists = await pool.query('SELECT 1 FROM users WHERE id = $1', [id]);
    if (!exists.rowCount) throw new SaasError(404, 'not_found', 'No such user.');
    const first = ts === null;
    const [{ rows }, pipeline] = await Promise.all([
      pool.query(ACTIVITY_SQL(types), [id, ts, limit + 1, key]),
      first
        ? pool.query(`SELECT status, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE source = 'extension')::int AS extension FROM user_pipeline WHERE user_id = $1 GROUP BY status`, [id])
        : { rows: [] },
    ]);
    const items = rows.slice(0, limit);
    reply.header('Cache-Control', 'no-store');
    return {
      items,
      next: rows.length > limit ? `${items[items.length - 1].at}|${items[items.length - 1].k}` : null,
      ...(first ? { pipeline: Object.fromEntries(pipeline.rows.map((r) => [r.status, { count: r.n, extension: r.extension }])) } : {}),
    };
  });

  // What a user put in: uploaded resumes (with the extracted text), generated documents, saved drafts, feedback messages. Plain data for the admin to read;
  // `flags` marks text with script/HTML, prompt-injection phrasing or shell-looking content so it can be looked at first.
  app.get('/v1/admin/users/:id/uploads', async (request, reply) => {
    const admin = await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'Not found.');
    await audit(admin, 'view_uploads', id);
    const [resumes, documents, feedback] = await Promise.all([
      pool.query(`SELECT id::text, name, filename, content_type, size, sha256, is_primary, created_at, left(text, 6000) AS text, length(text) AS text_len FROM resumes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
      pool.query(`SELECT id::text, kind, filename, content_type, size, sha256, created_at FROM documents WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
      pool.query(`SELECT id::text, kind, status, created_at, left(message, 2000) AS message FROM app_feedback WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
    ]);
    const flag = (t: string | null) => {
      const f: string[] = [];
      if (!t) return f;
      if (/<\s*(script|iframe|object|embed|svg|img)\b|javascript:|\bon(error|load|click)\s*=/i.test(t)) f.push('html/script');
      if (/ignore (all |any )?(previous|prior|above) (instructions|prompts?)|disregard .{0,30}instructions|system prompt|you are now\b/i.test(t)) f.push('prompt injection');
      if (/\$\(|`[^`]{2,}`.*\b(curl|wget|bash|sh)\b|;\s*(rm|curl|wget|nc|bash)\s|\|\s*(sh|bash)\b|\b(eval|exec)\s*\(|\{\{.*\}\}/i.test(t)) f.push('shell/template');
      if (/[A-Za-z0-9+\/]{200,}={0,2}/.test(t)) f.push('long base64-like blob');
      return f;
    };
    reply.header('Cache-Control', 'no-store');
    return {
      resumes: resumes.rows.map((r) => ({ ...r, flags: flag(r.text) })),
      documents: documents.rows,
      feedback: feedback.rows.map((r) => ({ ...r, flags: flag(r.message) })),
    };
  });

  // The original uploaded file (resume or generated document), decrypted. Always sent as a download, never rendered, and audited.
  app.get('/v1/admin/users/:id/files/:kind/:fid', async (request, reply) => {
    const admin = await requireAdmin(request);
    const p = request.params as { id: string; kind: string; fid: string };
    if (!isValidUuid(p.id) || !isValidUuid(p.fid) || !['resume', 'document'].includes(p.kind)) throw new SaasError(404, 'not_found', 'Not found.');
    const { rows } = await pool.query(`SELECT filename, storage_key FROM ${p.kind === 'resume' ? 'resumes' : 'documents'} WHERE id = $1 AND user_id = $2`, [p.fid, p.id]);
    if (!rows[0]) throw new SaasError(404, 'not_found', 'Not found.');
    await audit(admin, 'download_file', p.id, { kind: p.kind, id: p.fid });
    const name = String(rows[0].filename).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    reply.header('Content-Type', 'application/octet-stream').header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${name}"`).header('Cache-Control', 'private, no-store');
    return reply.send(await readFileDecrypted(rows[0].storage_key));
  });
}
