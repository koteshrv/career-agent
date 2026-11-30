import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hashClientIp } from '../app';
import { EVENT_NAMES, emit, isBotUserAgent, scrub } from '../events';
import { logError } from '../errorLog';
import { checkRateLimit } from '../redis';
import { clientIp, requireUser } from './session';

/**
 * POST /v1/events {events:[{name, props?, route?}]} (1..20) and POST /v1/client-errors: first-party analytics, see
 * src/events.ts. Auth is optional (a session cookie attaches the user id). Both always answer 204: bad, unknown,
 * over-limit or failed input is dropped silently, so a tracker can never break a page. No cookie is set.
 */
const EVENTS_PER_MIN = 120, ERRORS_PER_MIN = 20;

async function who(request: FastifyRequest): Promise<string | null> {
  return requireUser(request).then((u) => u.id, () => null);
}
const allowed = (key: string, max: number, bucket: string) => checkRateLimit(key, max, 60, bucket).catch(() => true);
const str = (v: unknown, max: number) => (typeof v === 'string' && v ? scrub(v, max) : undefined);
const int = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1e7 ? (v as number) : undefined);

export async function eventRoutes(app: FastifyInstance) {
  app.post('/v1/events', async (request, reply) => {
    const events = (request.body as { events?: unknown } | null)?.events;
    // ponytail: a User-Agent check only; bots that fake a browser's still count. Add a Cloudflare bot score check if they matter.
    if (Array.isArray(events) && events.length && !isBotUserAgent(request.headers['user-agent'])) {
      const ipHash = hashClientIp(clientIp(request));
      const userId = await who(request);
      if (await allowed(ipHash, EVENTS_PER_MIN, 'events') && (!userId || await allowed(userId, EVENTS_PER_MIN, 'events-user'))) {
        for (const e of events.slice(0, 20)) {
          if (e && typeof e.name === 'string' && EVENT_NAMES.has(e.name) && e.name !== 'client_error' && e.name !== 'api_error') {
            emit({ name: e.name, userId, props: e.props, route: e.route, req: request });
          }
        }
      }
    }
    return reply.code(204).send();
  });

  app.post('/v1/client-errors', async (request, reply) => {
    const b = (request.body ?? {}) as Record<string, unknown>;
    const message = str(b.message, 300);
    if (message && await allowed(hashClientIp(clientIp(request)), ERRORS_PER_MIN, 'client-errors')) {
      const userId = await who(request);
      logError({
        source: 'client', method: 'CLIENT', route: typeof b.route === 'string' ? scrub(b.route, 120) : null, user_id: userId, message,
        stack: str(b.stack, 4000), ua: request.headers['user-agent'], req_id: request.id,
      });
      emit({
        name: 'client_error', userId, route: b.route, maxBytes: 2400, maxStr: 1500,
        props: { message, source: str(b.source, 200), line: int(b.line), col: int(b.col), stack: str(b.stack, 1500) },
        req: request,
      });
    }
    return reply.code(204).send();
  });
}
