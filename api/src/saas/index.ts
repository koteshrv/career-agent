import type { FastifyError, FastifyInstance } from 'fastify';
import { config } from '../config';
import { adminRoutes } from './admin';
import { adminOpsRoutes } from './adminOps';
import { statusRoutes } from './status';

import { adminExtraRoutes } from './adminExtras';
import { adminAnalyticsRoutes } from './adminAnalytics';
import { adminAiCostRoutes } from './adminAiCost';
import { adminObsRoutes } from './adminObs';
import { adminCostSettingsRoutes } from './costSettings';
import { featureRoutes } from './features';
import { adminCostSummaryRoutes } from './adminCostSummary';
import { aiRoutes } from './ai';
import { alertsRoutes } from './alerts';
import { autofillReportRoutes } from './autofillReports';
import { authRoutes } from './auth';
import { billingRoutes } from './billing';
import { pricingRoutes } from './pricing';
import { digestRoutes } from './digest';
import { mailRoutes } from './mail';
import { adminMailRoutes } from './adminMail';
import { adminNotificationRoutes } from './adminNotifications';
import { notificationRoutes } from './notifications';
import { feedbackRoutes } from './feedback';
import { feedRoutes } from './feed';
import { matchingRoutes } from './matching';
import { nodeTokenRoutes } from './nodeTokens';
import { profileRoutes } from './profile';
import { pushRoutes } from './push';
import { referralLinkRoutes } from './referralLinks';
import { SaasError, applySessionRefresh, extensionBearer, peekUser, proxyAdmin } from './session';
import { logRequestError } from '../errorLog';
import { followRoutes } from './follows';
import { searchRoutes } from './searches';
import { storageRoutes } from './storage';
import { syncRoutes } from './sync';
import { accountRoutes } from './account';
import { telegramRoutes } from './telegram';
import { resumeRoutes } from './resume';
import { eventRoutes } from './events';
import { adminApiMetricsRoutes } from './adminApiMetrics';
import { SELFHOST } from '../selfhost/env';
import { selfhostRoutes } from '../selfhost';

const DEFAULT_CODES: Record<number, string> = {
  400: 'invalid_input', 401: 'unauthenticated', 403: 'csrf', 404: 'not_found',
  409: 'conflict', 413: 'too_large', 415: 'invalid_input', 429: 'rate_limited',
};

/**
 * The SaaS account API (/v1/auth, /v1/account, /v1/billing, /v1/ai, /v1/profile,
 * /v1/matches, /v1/cron, /v1/digest, /v1/resumes, /v1/resume/render, /v1/documents, /v1/push, /v1/telegram, /v1/feed, /v1/config,
 * /v1/referrals/mine, /v1/feedback, /v1/admin/* (the owner's area, src/saas/admin.ts), and account sync: /v1/profile/details, /v1/pipeline, /v1/scores, /v1/drafts, /v1/answers,
 * /v1/account/import, DELETE /v1/account, GET /v1/account/export), as one
 * encapsulated plugin: its CSRF check, JSON parser and `{ error, code }`
 * error shape apply to these routes only.
 */
export async function saasPlugin(app: FastifyInstance) {
  // The web client sends content-type: application/json on body-less POST and
  // DELETE calls (signout, cancel, account delete); treat an empty body as {}.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '') return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new SaasError(400, 'invalid_input', 'The request body is not valid JSON.'), undefined);
    }
  });

  // CSRF (contract 2.3): state-changing requests need an allowlisted Origin
  // and a JSON body, which forces a preflight from any other origin. The
  // provider webhooks are server-to-server and verify their own signature.
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'POST' && request.method !== 'PUT' && request.method !== 'PATCH' && request.method !== 'DELETE') return;
    // Server-to-server, each with its own secret: the provider webhooks verify
    // a signature, the reconcile and /v1/cron routes a cron token, and the
    // digest's one-click unsubscribe (posted by mail clients) a signed token, the Telegram webhook its secret.
    if (
      request.url.startsWith('/v1/billing/webhooks/') || request.url === '/v1/billing/reconcile' ||
      request.url.startsWith('/v1/cron/') || request.url.startsWith('/v1/digest/unsubscribe?') ||
      request.url.startsWith('/v1/email/unsubscribe?') || request.url.startsWith('/v1/email/webhook?') ||
      request.url.startsWith('/v1/telegram/webhook/')
    ) return;
    // The extension's bearer token (requireUserOrExtension) is never sent by a browser on its own, and a route that
    // accepts it then ignores the cookie: there is nothing to forge. The extension's origin is chrome-extension://.
    // The dashboard's admin proxy (ADMIN_PROXY_TOKEN, private socket, no cookie) is server-to-server too.
    const origin = request.headers.origin;
    // Self-host: the root hook in src/selfhost already applied its Origin rule to every write.
    if (SELFHOST) { /* checked */ } else if (request.url.startsWith('/v1/admin/') && proxyAdmin(request)) { /* no browser involved */ } else if (extensionBearer(request) === undefined && (!origin || !config.allowedOrigins.includes(origin))) {
      throw new SaasError(403, 'csrf', 'This request was blocked for your security. Please reload the page and try again.');
    }
    const type = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    // File uploads are multipart; the Origin check above is what guards them.
    const upload = request.method === 'POST' && (request.url === '/v1/resumes' || request.url === '/v1/documents');
    if (type !== 'application/json' && !(upload && type === 'multipart/form-data')) {
      throw new SaasError(415, 'invalid_input', upload ? 'Upload the file as multipart/form-data.' : 'Requests must be sent as JSON.');
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    applySessionRefresh(request, reply);
    return payload;
  });

  app.setErrorHandler((error: FastifyError & { retryAfter?: number }, request, reply) => {
    const status = typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (status >= 500) { request.log.error(error); logRequestError(request, status, error, peekUser); }
    else request.log.info({ err: error }, 'Request rejected');
    // Our own errors carry a snake_case code and a user-facing message;
    // anything else (Fastify, Postgres) gets a generic one.
    const own = error instanceof SaasError || /^[a-z_]+$/.test(String(error.code));
    const code = own ? String(error.code) : DEFAULT_CODES[status] ?? (status >= 500 ? 'internal' : 'invalid_input');
    const message = own
      ? error.message
      : status >= 500
        ? 'Something went wrong on our side. Please try again.'
        : 'The request was not valid.';
    if (error.retryAfter) reply.header('Retry-After', error.retryAfter);
    return reply.status(status).send({ error: message, code, ...(status >= 500 ? { request_id: request.id } : {}) });
  });

  await app.register(authRoutes);
  await app.register(billingRoutes);
  await app.register(pricingRoutes);
  await app.register(aiRoutes);
  await app.register(profileRoutes);
  await app.register(matchingRoutes);
  await app.register(digestRoutes);
  await app.register(mailRoutes);
  await app.register(adminMailRoutes);
  await app.register(adminNotificationRoutes);
  await app.register(notificationRoutes);
  await app.register(nodeTokenRoutes);
  await app.register(feedRoutes);
  await app.register(storageRoutes);
  await app.register(pushRoutes);
  await app.register(resumeRoutes);
  await app.register(telegramRoutes);
  await app.register(alertsRoutes);

  // Public, for the web app: where to get the extension and which id to message. EXTENSION_STORE_URL unset (not
  // published yet) leaves storeUrl out.
  app.get('/v1/config', async (_request, reply) => {
    const { EXTENSION_STORE_URL: storeUrl, EXTENSION_VERSION: version } = process.env;
    reply.header('Cache-Control', 'public, max-age=300');
    return {
      extension: { ...(storeUrl ? { storeUrl } : {}), id: process.env.EXTENSION_ID || 'flinemhgajjplodcfjnplecffnilcnoi', ...(version ? { version } : {}) },
    };
  });

  await app.register(feedbackRoutes);
  await app.register(adminRoutes);
  await app.register(adminOpsRoutes);
  await app.register(statusRoutes);

  await app.register(adminExtraRoutes);
  await app.register(adminApiMetricsRoutes);
  await app.register(eventRoutes);
  await app.register(adminAnalyticsRoutes);
  await app.register(adminAiCostRoutes);
  await app.register(adminObsRoutes);
  await app.register(adminCostSettingsRoutes);
  await app.register(featureRoutes);
  await app.register(adminCostSummaryRoutes);
  await app.register(searchRoutes);
  await app.register(followRoutes);
  await app.register(referralLinkRoutes);
  await app.register(syncRoutes);
  await app.register(accountRoutes);
  await app.register(autofillReportRoutes);
  if (SELFHOST) await app.register(selfhostRoutes);
}
