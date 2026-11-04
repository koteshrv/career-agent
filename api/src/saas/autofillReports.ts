import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { requireAdmin } from './admin';
import { ruleCandidates } from './ai';
import { requireUserOrExtension, SaasError } from './session';

/**
 * Fields the extension's autofill could not fill, so the rules can be improved from data. POST /v1/extension/field-reports
 * (the extension's bearer, batches of up to 50) and the owner's reads, GET /v1/admin/autofill-reports. Structure only:
 * labels, control attributes, option labels. No values, no user id is stored. The server re-cleans every field, so a
 * modified client cannot store a query string or a typed value.
 */

export const REASONS = ['ai_mapped', 'no_match', 'no_profile_value', 'widget_unsupported', 'upload_blocked', 'needs_ai', 'needs_user'] as const;
const REASON_SET = new Set<string>(REASONS);
const MAX_BATCH = 50;
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const CANONICAL = /^[A-Za-z0-9_:.-]{0,64}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]{0,98}[a-z0-9])?$/;

const clean = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** An id-like path segment: a UUID, a long token, or anything with 4+ digits ("job-12345"). */
const idLike = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /\d{4,}/.test(s) || (s.length >= 16 && /\d/.test(s)) || (s.length >= 20 && /^[A-Za-z0-9_-]+$/.test(s));

/** Path of a URL or path string without query and fragment, at most 4 segments, id-like segments as ":id". */
export function cleanPath(v: unknown): string {
  const raw = clean(v, 300).split(/[?#]/)[0];
  const segs = raw.split('/').filter(Boolean).slice(0, 4).map((s) => (idLike(s) ? ':id' : s.slice(0, 40).toLowerCase()));
  return `/${segs.join('/')}`;
}

export interface CleanReport {
  ats: string; host: string; path: string; label: string; canonical: string; reason: string;
  field: Record<string, unknown>; version: string;
}

/** null when the report is not usable. A label with an email address or a long digit run is dropped, not stored. */
export function cleanReport(r: unknown, version: string): CleanReport | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const ats = clean(o.ats, 32).toLowerCase();
  const host = clean(o.host, 100).toLowerCase();
  const label = clean(o.label, 200);
  const canonical = clean(o.canonical, 64);
  const reason = clean(o.reason, 32);
  if (!SLUG.test(ats) || !HOST.test(host) || !label || !REASON_SET.has(reason) || !CANONICAL.test(canonical)) return null;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+|\d{7,}/.test(label)) return null;
  const f = (o.field && typeof o.field === 'object' ? o.field : {}) as Record<string, unknown>;
  const options = Array.isArray(f.options) ? f.options.slice(0, 30).map((x) => clean(x, 80)).filter(Boolean) : [];
  const field: Record<string, unknown> = {
    type: clean(f.type, 24), tag: clean(f.tag, 16), role: clean(f.role, 24), autocomplete: clean(f.autocomplete, 40),
    name: clean(f.name, 80), id: clean(f.id, 80), required: f.required === true,
    ...(options.length ? { options } : {}),
  };
  return { ats, host, path: cleanPath(o.path), label, canonical, reason, field, version: clean(version, 20) };
}

const cell = (v: unknown) => {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(' | ') : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function autofillReportRoutes(app: FastifyInstance) {
  app.post('/v1/extension/field-reports', {
    bodyLimit: 128 * 1024,
    schema: { body: { type: 'object', required: ['reports'], properties: { reports: { type: 'array', maxItems: MAX_BATCH }, version: { type: 'string', maxLength: 20 } } } },
  }, async (request, reply) => {
    const user = await requireUserOrExtension(request);
    // 30 batches an hour per user: a form is one batch, so this is generous for people and tight for scripts.
    if (!(await checkRateLimit(user.id, 30, 3600, 'field-reports').catch(() => true))) {
      throw new SaasError(429, 'rate_limited', 'Too many reports. Try again later.', 3600);
    }
    const body = request.body as { reports: unknown[]; version?: string };
    // Duplicates inside one batch count once: one form, one sighting.
    const seen = new Map<string, CleanReport>();
    for (const r of body.reports) {
      const c = cleanReport(r, body.version ?? '');
      if (c) seen.set(`${c.host}\u0000${c.label}\u0000${c.canonical}\u0000${c.reason}`, c);
    }
    for (const c of seen.values()) {
      await pool.query(
        `INSERT INTO autofill_reports (ats, host, path, label, canonical, reason, field, ext_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
         ON CONFLICT (host, label, canonical, reason)
         DO UPDATE SET count = autofill_reports.count + 1, last_seen_at = now(), path = EXCLUDED.path, field = EXCLUDED.field,
                       ext_version = EXCLUDED.ext_version, ats = EXCLUDED.ats`,
        [c.ats, c.host, c.path, c.label, c.canonical, c.reason, JSON.stringify(c.field), c.version || null]
      );
    }
    reply.header('Cache-Control', 'no-store');
    return { accepted: seen.size, dropped: body.reports.length - seen.size };
  });

  // Grouped by host + label, most reported first. ?ats=&reason=&host=&since=ISO&limit=&format=csv
  app.get('/v1/admin/autofill-reports', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (q.ats) add('ats = ?', q.ats.toLowerCase());
    if (q.reason) {
      if (!REASON_SET.has(q.reason)) throw new SaasError(400, 'invalid_input', `reason must be one of ${REASONS.join(', ')}.`);
      add('reason = ?', q.reason);
    }
    if (q.host) add('host = ?', q.host.toLowerCase());
    if (q.since) {
      const d = new Date(q.since);
      if (Number.isNaN(d.getTime())) throw new SaasError(400, 'invalid_input', '`since` must be an ISO date.');
      add('last_seen_at >= ?', d);
    }
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 100, 1), 1000);
    if (q.group === 'pattern') {
      // Top unresolved fields: per (ats, label, field type), what no rule placed (needs_user is by design, not a gap), and
      // which key the AI chose for the same pattern. `rules` is the promotion evidence (see AUTOFILL_PROMOTE_*).
      const { rows: patterns } = await pool.query(
        `SELECT ats, label, field->>'type' AS type,
                SUM(count) FILTER (WHERE reason NOT IN ('ai_mapped', 'needs_user'))::int AS unresolved,
                SUM(count) FILTER (WHERE reason = 'ai_mapped')::int AS ai_resolved,
                array_agg(DISTINCT canonical) FILTER (WHERE reason = 'ai_mapped' AND canonical <> '') AS ai_keys,
                array_agg(DISTINCT reason ORDER BY reason) AS reasons, MAX(last_seen_at) AS last_seen
         FROM autofill_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         GROUP BY ats, label, field->>'type'
         HAVING SUM(count) FILTER (WHERE reason NOT IN ('ai_mapped', 'needs_user')) > 0
         ORDER BY unresolved DESC, MAX(last_seen_at) DESC LIMIT ${limit}`,
        params
      );
      reply.header('Cache-Control', 'no-store');
      return { patterns, rules: await ruleCandidates(limit) };
    }
    const { rows } = await pool.query(
      `SELECT host, label, MIN(ats) AS ats, SUM(count)::int AS count, MAX(last_seen_at) AS last_seen,
              array_agg(DISTINCT reason ORDER BY reason) AS reasons,
              array_agg(DISTINCT canonical) FILTER (WHERE canonical <> '') AS canonicals,
              (array_agg(path ORDER BY last_seen_at DESC))[1] AS path,
              (array_agg(field ORDER BY last_seen_at DESC))[1] AS field,
              (array_agg(ext_version ORDER BY last_seen_at DESC))[1] AS ext_version
       FROM autofill_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       GROUP BY host, label ORDER BY SUM(count) DESC, MAX(last_seen_at) DESC LIMIT ${limit}`,
      params
    );
    reply.header('Cache-Control', 'no-store');
    if (q.format === 'csv') {
      const cols = ['host', 'label', 'ats', 'count', 'reasons', 'canonicals', 'path', 'type', 'tag', 'role', 'autocomplete', 'name', 'id', 'required', 'options', 'ext_version', 'last_seen'];
      const flat = rows.map((r) => ({ ...r, ...r.field, canonicals: r.canonicals ?? [], options: r.field?.options ?? [] }));
      reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="autofill-reports.csv"');
      return [cols.join(','), ...flat.map((r) => cols.map((c) => cell((r as Record<string, unknown>)[c])).join(','))].join('\n') + '\n';
    }
    return { reports: rows };
  });
}
