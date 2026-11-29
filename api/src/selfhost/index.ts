import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { escapeLike } from '../app';
import { getProviderFromState, saveAiConfig, setAiConfigHooks, testProvider, type AiConfigInput } from '../ai';
import { createSession, getSessionPayload, requireUser, SaasError } from '../saas/session';
import { LOCAL_USER, passwordOk } from './auth';
import { rotateToken, selfhost } from './env';
import { blockedInSelfhost, casBearer, hostAllowed, originAllowed } from './guards';
import { aiConfigHooks, getState, setState } from './state';
import { startSelfhostTelemetry } from './telemetry';
import { liveProgress } from './progress';
import { probeBridge, savedBridgeKey } from './bridge';
import { startRankFreshness } from './rankFresh';
import { embedPending, enrichCounts, enrichmentView, enrichPausedReason, enrichProgress, getEnrichConfig, kickEnrichment,
  refreshEmbedder, resumeEnrichment, saveEnrichment, startSelfhostEnrichment, testEmbeddings, type EnrichInput } from './enrich';

/**
 * Self-host mode (SELFHOST=1): root hooks, boot tasks and the /v1/selfhost/* routes (contract sections 3-5,
 * docs/SELFHOST.md). Nothing here is loaded into the hosted API's request path.
 */

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SCHEDULES = [0, 3, 6, 12, 24];
const DEFAULT_EVERY_HOURS = 12;
const RUN_STALE_MS = 6 * 3600_000; // an unfinished run older than this is a crashed crawler
const MAX_IDS = 5000;

export const selfhostOriginOk = (request: FastifyRequest) =>
  originAllowed({
    origin: request.headers.origin, host: request.headers.host,
    bearer: casBearer(request.headers.authorization) !== undefined, extensionId: selfhost!.extensionId,
  });

/** Root hooks (src/app.ts calls this right after creating the app, so they run first on every route). */
export function installSelfhost(app: FastifyInstance): void {
  setAiConfigHooks(aiConfigHooks); // src/ai reads and writes its config in selfhost_state
  app.addHook('onRequest', async (request, reply) => {
    // Every route, /health too: a proxy in front must forward the browser's Host (nginx: proxy_set_header Host $http_host).
    if (!hostAllowed(request.headers.host, selfhost!.allowedHosts)) {
      return reply.status(421).send({ error: 'This host name is not allowed. Add it to ALLOWED_HOSTS.', code: 'misdirected' });
    }
    if (blockedInSelfhost(request.method, request.url)) return reply.status(404).send({ error: 'Not found', code: 'not_found' });
    // Every write, inside the account routes or not: the page's own origin, or Bearer cas_ from a script/the extension.
    if (STATE_CHANGING.has(request.method) && !selfhostOriginOk(request)) {
      return reply.status(403).send({ error: 'This request was blocked for your security. Please reload the page and try again.', code: 'csrf' });
    }
  });
}

/** After migrate() at boot: the local user, install id, default schedule, then schema_ready for the crawler. */
export async function bootSelfhost(log: FastifyBaseLogger): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, email, email_verified) VALUES ($1, $2, TRUE) ON CONFLICT DO NOTHING`, [LOCAL_USER.id, LOCAL_USER.email]
  );
  await pool.query(
    `INSERT INTO selfhost_state (key, value) VALUES ('install_id', to_jsonb(gen_random_uuid()::text)), ('schedule', $1::jsonb)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({ every_hours: DEFAULT_EVERY_HOURS })]
  );
  await setState('schema_ready', true);
  startSelfhostTelemetry(log);
  startSelfhostEnrichment(log);
  startRankFreshness(log);
}

// ---------------------------------------------------------------- input checks

const bad = (message: string) => new SaasError(400, 'invalid_input', message);
const optStr = (v: unknown, max: number, name: string): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > max) throw bad(`${name} must be text of at most ${max} characters.`);
  return v;
};
const ids = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > MAX_IDS || !v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200)) {
    throw bad(`${name} must be a list of at most ${MAX_IDS} board ids.`);
  }
  return v;
};
/** Bearer callers (extension, scripts) may not read or rotate the token: only the web page with its cookie. */
async function cookieUser(request: FastifyRequest) {
  if (casBearer(request.headers.authorization) !== undefined) throw new SaasError(403, 'cookie_only', 'Open Settings > Self-host in the web app for the token.');
  return requireUser(request);
}
const tokenHint = (t: string) => `${t.slice(0, 6)}…${t.slice(-2)}`;
const titleize = (id: string) => id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export async function crawlerStatus(now = Date.now()) {
  const [run, schedule, boards, jobs, rawProgress, queued] = await Promise.all([
    pool.query(`SELECT started_at, finished_at, jobs_seen, errors FROM selfhost_crawl_runs ORDER BY started_at DESC LIMIT 1`),
    getState<{ every_hours?: number }>('schedule'),
    pool.query(`SELECT COUNT(*)::int AS n FROM selfhost_boards WHERE selected`),
    pool.query(`SELECT COUNT(*)::int AS n FROM jobs WHERE status = 'active'`),
    getState<unknown>('crawl_progress'),
    pool.query(`SELECT min(requested_at) AS at FROM selfhost_crawl_requests WHERE claimed_at IS NULL`),
  ]);
  const last = run.rows[0];
  const every = schedule?.every_hours ?? DEFAULT_EVERY_HOURS;
  const started = last ? new Date(last.started_at).getTime() : null;
  const runState: 'idle' | 'running' | 'error' = !last ? 'idle'
    : !last.finished_at ? (now - started! < RUN_STALE_MS ? 'running' : 'error')
    : Array.isArray(last.errors) && last.errors.length > 0 && last.jobs_seen === 0 ? 'error' : 'idle';
  const queuedAt = queued.rows[0]?.at ? new Date(queued.rows[0].at).toISOString() : null;
  const progress = liveProgress(rawProgress, { running: runState === 'running', queuedAt, now });
  return {
    // A queued request or a live progress (catalog load before the first board) is a crawl on its way.
    state: progress && runState !== 'running' ? 'running' as const : runState,
    progress,
    last_run_at: last ? new Date(last.started_at).toISOString() : null,
    next_run_at: started !== null && every > 0 ? new Date(started + every * 3600_000).toISOString() : null,
    every_hours: every,
    boards_selected: boards.rows[0].n as number,
    jobs_active: jobs.rows[0].n as number,
  };
}

/** GET /v1/selfhost/status `enrichment`: settings summary, pending counts and the run in flight. */
export async function enrichmentStatus() {
  const [cfg, counts, embedLeft, view] = await Promise.all([getEnrichConfig(), enrichCounts(), embedPending(), enrichmentView()]);
  return {
    enabled: cfg.enabled, daily_cap: cfg.daily_cap, batch_size: cfg.batch_size, scope: cfg.scope,
    pending: counts.pending, done_today: counts.done_today, needs_roles: counts.needs_roles,
    embed_enabled: view.embed.enabled, embed_pending: embedLeft,
    progress: enrichProgress(), problem: enrichPausedReason(),
  };
}

// ---------------------------------------------------------------- routes (inside saasPlugin: its JSON parser and error shape)

export async function selfhostRoutes(app: FastifyInstance) {
  app.post('/v1/selfhost/login', async (request, reply) => {
    if (!(await passwordOk(request, (request.body as any)?.password))) throw new SaasError(401, 'invalid_password', 'That password is not right.');
    await createSession(request, reply, LOCAL_USER.id);
    return { ok: true };
  });

  // The contract's name for the web's session read (same body as GET /v1/auth/session).
  app.get('/v1/session', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(request).catch((err) => { if (err?.statusCode === 401) return null; throw err; });
    return user ? getSessionPayload(user.id) : { user: null };
  });

  app.get('/v1/selfhost/status', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const [ai, crawler, enrichment] = await Promise.all([getProviderFromState(), crawlerStatus(), enrichmentStatus()]);
    return {
      version: config.version,
      ai: { kind: ai.kind, model: ai.model, configured: ai.kind !== 'none' },
      crawler,
      enrichment,
      extension: { token_hint: tokenHint(selfhost!.token) },
      telemetry: selfhost!.telemetry,
    };
  });

  // The stored config as the web shows it: never the key itself.
  const aiView = async () => {
    const c = await aiConfigHooks.loadConfig();
    return { kind: c?.kind ?? 'none', base_url: c?.base_url ?? null, model: c?.model ?? '', has_key: !!c?.api_key };
  };
  app.get('/v1/selfhost/ai', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return aiView();
  });

  // Validation and the key rule (omitted keeps it for the same kind + endpoint, '' clears it) are src/ai's saveAiConfig.
  // Cookie only, like the token routes: the extension never sets the provider, and a Bearer token must not re-point it.
  app.put('/v1/selfhost/ai', async (request) => {
    await cookieUser(request);
    await saveAiConfig((request.body ?? {}) as AiConfigInput);
    resumeEnrichment(); // a key or model problem that paused enrichment may be fixed now
    await refreshEmbedder().catch(() => undefined); // embeddings "same as the AI provider" follow it
    return aiView();
  });

  // Optional enrichment and embeddings (src/selfhost/enrich.ts), both off by default. PUT is cookie only, like PUT ai:
  // it can hold an embedding key and point it at an endpoint.
  app.get('/v1/selfhost/enrichment', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return { ...(await enrichmentView()), status: await enrichmentStatus() };
  });
  app.put('/v1/selfhost/enrichment', async (request) => {
    await cookieUser(request);
    await saveEnrichment((request.body ?? {}) as EnrichInput, request.log);
    return { ...(await enrichmentView()), status: await enrichmentStatus() };
  });
  app.post('/v1/selfhost/enrichment/run', async (request, reply) => {
    await requireUser(request);
    resumeEnrichment();
    kickEnrichment(request.log);
    return reply.status(202).send({ ok: true });
  });
  app.post('/v1/selfhost/embeddings/test', async (request) => {
    await requireUser(request);
    return testEmbeddings();
  });

  // Is the CLI bridge running on this computer (fixed address, see bridge.ts)? GET uses the saved key only when it is the
  // bridge's; POST {api_key} checks a key the user just pasted (it goes nowhere but the bridge).
  app.get('/v1/selfhost/ai/bridge', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return probeBridge(savedBridgeKey(await aiConfigHooks.loadConfig()));
  });
  app.post('/v1/selfhost/ai/bridge', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const pasted = (request.body as any)?.api_key;
    return probeBridge(typeof pasted === 'string' && pasted.trim() ? pasted : savedBridgeKey(await aiConfigHooks.loadConfig()));
  });

  app.post('/v1/selfhost/ai/test', async (request) => {
    await requireUser(request);
    return testProvider();
  });

  app.get('/v1/selfhost/token', async (request, reply) => {
    await cookieUser(request);
    reply.header('Cache-Control', 'no-store');
    return { token: selfhost!.token };
  });

  app.post('/v1/selfhost/token/rotate', async (request, reply) => {
    await cookieUser(request);
    if (selfhost!.tokenFromEnv) throw new SaasError(409, 'token_from_env', 'SELFHOST_TOKEN is set in the environment: change it there.');
    reply.header('Cache-Control', 'no-store');
    return { token: rotateToken(selfhost!) };
  });

  app.get('/v1/selfhost/boards', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const q = request.query as Record<string, unknown>;
    const text = optStr(q.q, 100, 'q');
    const sel = q.selected === undefined || q.selected === '' ? null : q.selected === 'true' || q.selected === '1';
    const limit = Math.min(200, Math.max(1, parseInt(String(q.limit ?? ''), 10) || 50));
    let after: [string, string] | null = null;
    const cursor = optStr(q.cursor, 600, 'cursor');
    if (cursor) {
      try { after = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8')); } catch { /* checked below */ }
      if (!Array.isArray(after) || after.length !== 2 || !after.every((x) => typeof x === 'string')) throw bad('cursor is not valid.');
    }
    const from = `FROM selfhost_catalog c LEFT JOIN selfhost_boards b ON b.catalog_id = c.id
       WHERE ($1::text IS NULL OR c.company ILIKE $1 OR c.id ILIKE $1)
         AND ($2::text IS NULL OR c.country = $2) AND ($3::text IS NULL OR c.provider = $3) AND ($4::text IS NULL OR c.domain = $4)
         AND ($5::boolean IS NULL OR COALESCE(b.selected, FALSE) = $5)`;
    const filters = [text ? `%${escapeLike(text)}%` : null, optStr(q.country, 10, 'country')?.toUpperCase() ?? null,
      optStr(q.provider, 50, 'provider') ?? null, optStr(q.domain, 100, 'domain') ?? null, sel];
    const [{ rows }, counted] = await Promise.all([
      pool.query(
        `SELECT c.id, c.company, c.provider, c.domain, c.country, c.url, c.api, c.extra, c.source, c.updated_at,
                COALESCE(b.selected, FALSE) AS selected
         ${from} AND ($6::text IS NULL OR (c.company, c.id) > ($6, $7))
         ORDER BY c.company, c.id LIMIT $8`,
        [...filters, after?.[0] ?? null, after?.[1] ?? null, limit + 1]
      ),
      pool.query(`SELECT COUNT(*)::int AS n ${from}`, filters),
    ]);
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const lastRow = page[page.length - 1];
    const selected = (await pool.query(`SELECT COUNT(*)::int AS n FROM selfhost_boards WHERE selected`)).rows[0].n;
    return {
      rows: page, selected, total: counted.rows[0].n as number,
      next_cursor: more ? Buffer.from(JSON.stringify([lastRow.company, lastRow.id])).toString('base64url') : null,
    };
  });

  // The crawler writes selfhost_state.presets = [{id, label, description, board_count}] at catalog load (its
  // config/presets.json order); before its first load, the ids found in catalog extra->'presets'.
  app.get('/v1/selfhost/boards/presets', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const stored = await getState<{ id: string; label?: string; description?: string; board_count?: number }[]>('presets');
    if (Array.isArray(stored) && stored.length) {
      return stored.map((p) => ({ id: p.id, label: p.label ?? titleize(p.id), ...(p.description ? { description: p.description } : {}), count: p.board_count ?? 0 }));
    }
    const { rows } = await pool.query(
      `SELECT p AS id, COUNT(*)::int AS count FROM selfhost_catalog c,
         jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.extra->'presets') = 'array' THEN c.extra->'presets' ELSE '[]'::jsonb END) p
       GROUP BY p ORDER BY count DESC, p`
    );
    return rows.map((r) => ({ id: r.id, label: titleize(r.id), count: r.count }));
  });

  app.put('/v1/selfhost/boards', async (request) => {
    await requireUser(request);
    const b = (request.body ?? {}) as Record<string, unknown>;
    const select = ids(b.select, 'select'), unselect = ids(b.unselect, 'unselect'), preset = optStr(b.preset, 100, 'preset');
    if (!select && !unselect && !preset) throw bad('Send select, unselect or preset.');
    const upsert = `ON CONFLICT (catalog_id) DO UPDATE SET selected = TRUE`;
    if (preset) await pool.query(`INSERT INTO selfhost_boards (catalog_id) SELECT id FROM selfhost_catalog WHERE extra->'presets' ? $1 ${upsert}`, [preset]);
    if (select) await pool.query(`INSERT INTO selfhost_boards (catalog_id) SELECT id FROM selfhost_catalog WHERE id = ANY($1) ${upsert}`, [select]);
    if (unselect) await pool.query(`UPDATE selfhost_boards SET selected = FALSE WHERE catalog_id = ANY($1)`, [unselect]);
    return { selected: (await pool.query(`SELECT COUNT(*)::int AS n FROM selfhost_boards WHERE selected`)).rows[0].n };
  });

  app.post('/v1/selfhost/crawl', async (request, reply) => {
    await requireUser(request);
    const board_ids = ids((request.body as any)?.board_ids, 'board_ids');
    const { rows } = await pool.query(`INSERT INTO selfhost_crawl_requests (board_ids) VALUES ($1) RETURNING id`, [board_ids ?? null]);
    return reply.status(202).send({ request_id: rows[0].id });
  });

  app.get('/v1/selfhost/crawl/runs', async (request, reply) => {
    await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const { rows } = await pool.query(
      `SELECT id, started_at, finished_at, boards, jobs_seen, jobs_new, jobs_expired, errors FROM selfhost_crawl_runs ORDER BY started_at DESC LIMIT 20`
    );
    return rows;
  });

  app.put('/v1/selfhost/schedule', async (request) => {
    await requireUser(request);
    const every = (request.body as any)?.every_hours;
    if (!SCHEDULES.includes(every)) throw bad(`every_hours must be one of ${SCHEDULES.join(', ')}.`);
    await setState('schedule', { every_hours: every });
    return { every_hours: every };
  });
}
