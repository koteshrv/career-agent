import type { FastifyInstance } from 'fastify';
import { pool, readPool } from '../db';
import { redis } from '../redis';
import { cronAuthorized } from './matching';
import { recordCron } from '../cronRuns';
import { geminiKeys } from './gemini-pool';
import { requireAdmin } from './admin';
import { SaasError } from './session';

/**
 * The public status page. GET /v1/status/public is public (/v1/status is the older stats.ts probe, which exposes pool use, so it stays as is), cached 30 s, and carries only: component states, a 24 h bar per
 * component, and the owner's incident notes. Never hostnames, versions, counts, error text or host metrics.
 * POST /v1/cron/status-check (x-cron-token) records one status_checks row per component and prunes past 30 days.
 * Owner: POST /v1/admin/incidents, POST /v1/admin/incidents/:id/resolve (audited).
 */
export type State = 'operational' | 'degraded' | 'outage';
export type Check = { id: string; name: string; state: State; ms: number | null; note?: string };

const NAMES: Record<string, string> = {
  website: 'Website', api: 'API', feed: 'Job feed freshness', search: 'Search', ai: 'AI features', signin: 'Sign-in',
};
const KEEP_DAYS = 30;
const FEED_DEGRADED_H = Number(process.env.STATUS_FEED_DEGRADED_HOURS) || 36;
const FEED_OUTAGE_H = Number(process.env.STATUS_FEED_OUTAGE_HOURS) || 96;

const worst = (a: State, b: State): State => (a === 'outage' || b === 'outage' ? 'outage' : a === 'degraded' || b === 'degraded' ? 'degraded' : 'operational');

/** Pure: the feed's state from the age of the newest pull. */
export function feedState(ageHours: number | null): State {
  if (ageHours === null) return 'outage';
  return ageHours >= FEED_OUTAGE_H ? 'outage' : ageHours >= FEED_DEGRADED_H ? 'degraded' : 'operational';
}

/** Pure: AI state from the last 30 minutes of ai_requests (upstream_error share) and whether any key is set. */
export function aiState(keys: number, total: number, failed: number): State {
  if (keys === 0) return 'outage';
  if (total >= 5 && failed / total > 0.5) return 'outage';
  if (total >= 5 && failed / total > 0.2) return 'degraded';
  return 'operational';
}

async function timed(id: string, fn: () => Promise<State | void>): Promise<Check> {
  const t = Date.now();
  let state: State = 'operational';
  try { state = (await fn()) || 'operational'; } catch { state = 'outage'; }
  return { id, name: NAMES[id], state, ms: Date.now() - t };
}

/**
 * The two components come from UptimeRobot (an outside probe, so it sees what users see). Without a key, the old inside checks
 * stand in. UptimeRobot status: 2 up, 8 seems down, 9 down; anything else (paused, not checked yet) is not counted as up.
 */
const UR_MONITORS: Record<string, string | undefined> = { website: process.env.UPTIMEROBOT_WEB_MONITOR, api: process.env.UPTIMEROBOT_API_MONITOR };
let urMemo: { at: number; body: Promise<Record<string, number>> } | null = null;

export const urState = (status: number | undefined): State => (status === 2 ? 'operational' : status === 8 ? 'degraded' : 'outage');

async function uptimeRobot(): Promise<Record<string, number>> {
  if (urMemo && Date.now() - urMemo.at < 60_000) return urMemo.body;
  const body = (async () => {
    const r = await fetch('https://api.uptimerobot.com/v2/getMonitors', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ api_key: process.env.UPTIMEROBOT_API_KEY!, format: 'json', monitors: Object.values(UR_MONITORS).filter(Boolean).join('-') }),
    });
    const j = (await r.json()) as { stat?: string; monitors?: { id: number; status: number }[] };
    if (j.stat !== 'ok' || !j.monitors) throw new Error('uptimerobot');
    return Object.fromEntries(j.monitors.map((m) => [String(m.id), m.status]));
  })();
  urMemo = { at: Date.now(), body };
  body.catch(() => { if (urMemo?.body === body) urMemo = null; });
  return body;
}

export async function runChecks(): Promise<Check[]> {
  if (process.env.UPTIMEROBOT_API_KEY && UR_MONITORS.api && UR_MONITORS.website) {
    return Promise.all(['website', 'api'].map((id) => timed(id, async () => urState((await uptimeRobot())[UR_MONITORS[id]!]))));
  }
  const web = process.env.STATUS_WEB_URL;
  return Promise.all([
    ...(web ? [timed('website', async () => { const r = await fetch(web, { method: 'HEAD', signal: AbortSignal.timeout(5000) }); return r.status < 500 ? 'operational' : 'outage'; })] : []),
    timed('api', async () => { await pool.query('SELECT 1'); await redis.ping().catch(() => { throw new Error('redis'); }); }),
  ]);
}

export async function recordChecks(checks: Check[]) {
  for (const c of checks) {
    await pool.query('INSERT INTO status_checks (component, ok, latency_ms) VALUES ($1, $2, $3)', [c.id, c.state !== 'outage', c.ms]);
  }
  await pool.query(`DELETE FROM status_checks WHERE at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
}

type Bar = 'operational' | 'degraded' | 'outage' | 'none';
/** Pure: one hour's checks to a bar cell. */
export function barOf(total: number, failed: number): Bar {
  return total === 0 ? 'none' : failed === 0 ? 'operational' : failed / total >= 0.5 ? 'outage' : 'degraded';
}

const EXPECTED_PER_HOUR = 12;

export async function publicStatus() {
  const [live, hist, inc] = await Promise.all([
    runChecks(),
    pool.query(
      `SELECT component, EXTRACT(EPOCH FROM date_trunc('hour', now()) - date_trunc('hour', at))::int / 3600 AS ago, COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE NOT ok)::int AS failed
         FROM status_checks WHERE at > date_trunc('hour', now()) - interval '23 hours' GROUP BY 1, 2`
    ),
    pool.query(
      `SELECT id::text, title, body, severity, component, started_at, resolved_at FROM incidents
        WHERE resolved_at IS NULL OR resolved_at > now() - interval '14 days' ORDER BY started_at DESC LIMIT 20`
    ),
  ]);
  const incidents = inc.rows.map((r) => ({
    id: r.id, title: r.title, body: r.body, severity: r.severity, component: r.component,
    started_at: r.started_at.toISOString(), resolved_at: r.resolved_at ? r.resolved_at.toISOString() : null,
  }));
  const components = live.map((c) => {
    const rows = hist.rows.filter((r) => r.component === c.id);
    // The checks run every 5 min (12 an hour). An hour past the first recorded one with fewer than half of them means nothing was
    // watching (the host or its link was down), so it counts as an outage rather than as a blank.
    const first = Math.max(-1, ...rows.map((x) => x.ago));
    const hourOf = (ago: number) => rows.find((x) => x.ago === ago);
    const bars: Bar[] = Array.from({ length: 24 }, (_, i) => {
      const ago = 23 - i, r = hourOf(ago);
      if (ago > 0 && ago < first && (r?.total ?? 0) < EXPECTED_PER_HOUR / 2) return 'outage';
      return r ? barOf(r.total, r.failed) : 'none';
    });
    let total = rows.reduce((n, r) => n + r.total, 0);
    let failed = rows.reduce((n, r) => n + r.failed, 0);
    for (let ago = 1; ago < first; ago++) { const missing = Math.max(0, EXPECTED_PER_HOUR - (hourOf(ago)?.total ?? 0)); total += missing; failed += missing; }
    return { id: c.id, name: c.name, state: c.state, uptime_24h: total ? Math.round((1000 * (total - failed)) / total) / 10 : null, bars };
  });
  let overall = components.reduce<State>((s, c) => worst(s, c.state), 'operational');
  if (incidents.some((i) => !i.resolved_at && i.severity !== 'info')) overall = worst(overall, 'degraded');
  return { state: overall, updated_at: new Date().toISOString(), components, incidents };
}

let cached: { at: number; body: Awaited<ReturnType<typeof publicStatus>> } | null = null;
export const resetStatusCache = () => { cached = null; };

const SEVERITIES = ['info', 'minor', 'major'];

export async function statusRoutes(app: FastifyInstance) {
  app.get('/v1/status/public', async (_request, reply) => {
    if (!cached || Date.now() - cached.at > 30_000) cached = { at: Date.now(), body: await publicStatus() };
    return reply.header('Cache-Control', 'public, max-age=30').send(cached.body);
  });

  app.post('/v1/cron/status-check', async (request, reply) => {
    if (!cronAuthorized(request, reply)) return reply;
    return recordCron('status-check', async () => {
      const checks = await runChecks();
      await recordChecks(checks);
      return { recorded: checks.length };
    });
  });

  app.post('/v1/admin/incidents', {
    schema: {
      body: {
        type: 'object', required: ['title'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 }, body: { type: 'string', maxLength: 4000 },
          severity: { type: 'string', enum: SEVERITIES }, component: { type: 'string', enum: Object.keys(NAMES) },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as { title: string; body?: string; severity?: string; component?: string };
    const { rows } = await pool.query(
      `INSERT INTO incidents (title, body, severity, component) VALUES ($1, $2, $3, $4) RETURNING id::text`,
      [b.title.trim(), b.body ?? '', b.severity ?? 'minor', b.component ?? null]
    );
    await pool.query('INSERT INTO admin_audit (admin_email, action, target, detail) VALUES ($1, $2, $3, $4::jsonb)', [
      admin.email, 'create_incident', rows[0].id, JSON.stringify({ title: b.title, severity: b.severity ?? 'minor' }),
    ]);
    resetStatusCache();
    return { ok: true, id: rows[0].id };
  });

  app.post('/v1/admin/incidents/:id/resolve', async (request) => {
    const admin = await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) throw new SaasError(404, 'not_found', 'No such incident.');
    const r = await pool.query('UPDATE incidents SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL', [id]);
    if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such open incident.');
    await pool.query('INSERT INTO admin_audit (admin_email, action, target, detail) VALUES ($1, $2, $3, $4::jsonb)', [admin.email, 'resolve_incident', id, '{}']);
    resetStatusCache();
    return { ok: true };
  });
}
