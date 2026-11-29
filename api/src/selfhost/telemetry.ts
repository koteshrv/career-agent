import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { emit } from '../events';
import { getProviderFromState } from '../ai';
import { selfhost } from './env';
import { getState, setState } from './state';

/**
 * Anonymous self-host telemetry (contract section 8, docs/SELFHOST.md "Telemetry"). A self-host install sends one
 * heartbeat a week to the hosted API with exactly these six fields and nothing else; TELEMETRY=off stops it.
 * The hosted API (not SELFHOST) receives it at POST /v1/telemetry/selfhost and keeps it as one product_events row
 * (`selfhost_heartbeat`, install_id as the anonymous visitor id; no IP, no location).
 */
export interface Heartbeat {
  install_id: string; version: string; ai_kind: string; boards_selected: number; jobs_active: number; runs_7d: number;
}
export const TELEMETRY_URL = 'https://api.careeragent.fyi/v1/telemetry/selfhost';
const WEEK_MS = 7 * 86_400_000;
const CHECK_MS = 6 * 3600_000;
const FIRST_CHECK_MS = 10 * 60_000;

export async function heartbeat(): Promise<Heartbeat> {
  const [installId, ai, counts] = await Promise.all([
    getState<string>('install_id'),
    getProviderFromState(),
    pool.query(`SELECT (SELECT COUNT(*) FROM selfhost_boards WHERE selected)::int AS boards,
                       (SELECT COUNT(*) FROM jobs WHERE status = 'active')::int AS jobs,
                       (SELECT COUNT(*) FROM selfhost_crawl_runs WHERE started_at > now() - interval '7 days')::int AS runs`),
  ]);
  const c = counts.rows[0];
  return { install_id: installId ?? '', version: config.version, ai_kind: ai.kind, boards_selected: c.boards, jobs_active: c.jobs, runs_7d: c.runs };
}

/** Sends the heartbeat when the last one is a week old. Never throws. */
export async function sendHeartbeatIfDue(log: FastifyBaseLogger, now = Date.now(), url = TELEMETRY_URL): Promise<boolean> {
  try {
    if (!selfhost?.telemetry) return false;
    const last = await getState<string>('telemetry_last_sent');
    if (last && now - Date.parse(last) < WEEK_MS) return false;
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await heartbeat()), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    await setState('telemetry_last_sent', new Date(now).toISOString());
    return true;
  } catch (err) {
    log.debug({ err }, 'selfhost heartbeat not sent');
    return false;
  }
}

export function startSelfhostTelemetry(log: FastifyBaseLogger): void {
  if (!selfhost?.telemetry) { log.info('Telemetry off (TELEMETRY=off)'); return; }
  setTimeout(() => void sendHeartbeatIfDue(log), FIRST_CHECK_MS).unref();
  setInterval(() => void sendHeartbeatIfDue(log), CHECK_MS).unref();
}

// ---------------------------------------------------------------- hosted receiver

const count = { type: 'integer', minimum: 0, maximum: 100_000_000 };
export const heartbeatSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['install_id', 'version', 'ai_kind', 'boards_selected', 'jobs_active', 'runs_7d'],
  properties: {
    install_id: { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' },
    version: { type: 'string', maxLength: 32, pattern: '^[0-9A-Za-z.+-]+$' },
    ai_kind: { type: 'string', enum: ['gemini', 'openai_compat', 'anthropic', 'none'] },
    boards_selected: count, jobs_active: count, runs_7d: count,
  },
} as const;

export async function telemetryReceiverRoutes(app: FastifyInstance) {
  app.post('/v1/telemetry/selfhost', {
    schema: { body: heartbeatSchema },
    // Per client address (TRUSTED_IP_HEADER), on top of the global limit: an install sends one a week.
    config: { budget: { bucket: 'selfhost-telemetry', max: 10, windowSecs: 3600 } },
  }, async (request, reply) => {
    const b = request.body as Heartbeat;
    emit({
      name: 'selfhost_heartbeat',
      props: { version: b.version, ai_kind: b.ai_kind, boards_selected: b.boards_selected, jobs_active: b.jobs_active, runs_7d: b.runs_7d },
      // Only the install id, as the visitor id: no Cloudflare location headers, no IP.
      req: { headers: { 'x-visitor-id': b.install_id } },
    });
    return reply.status(204).send();
  });
}
