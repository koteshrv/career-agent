import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { audit, requireAdmin } from './admin';
import { campaignStats, getEmailSettings, runWinbackLocked, saveEmailSettings, rotateWebhookSecret, sendTest, validateEmailSettings, webhookUrl } from './mail';
import { SaasError } from './session';

/**
 * Admin > Email: GET (settings, per-campaign stats, whether Brevo is configured, the webhook URL to paste into Brevo),
 * PUT /settings (win-back schedule, audited), POST /preview (dry run: who would get win-back mail now, ignoring the hour and
 * the enabled switch), POST /run (really sends one batch now, within the daily cap) and POST /test (a sample to the admin's own address).
 */
export async function adminMailRoutes(app: FastifyInstance) {
  app.get('/v1/admin/email', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    return { settings: await getEmailSettings(), stats: await campaignStats(), configured: !!config.brevoApiKey, webhook_url: await webhookUrl() };
  });

  app.put('/v1/admin/email/settings', async (request, reply) => {
    const admin = await requireAdmin(request);
    try {
      const patch = validateEmailSettings(request.body);
      const before = await getEmailSettings();
      const after = await saveEmailSettings(patch, admin.email);
      await audit(admin, 'update_email_settings', null, { before, after });
      reply.header('Cache-Control', 'no-store');
      return after;
    } catch (err) {
      if (err instanceof SaasError) throw err;
      throw new SaasError(400, 'invalid_input', (err as Error).message);
    }
  });

  app.post('/v1/admin/email/preview', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    return (await runWinbackLocked(request.log, { force: true, dry: true })) ?? { status: 'already_running' };
  });

  app.post('/v1/admin/email/run', async (request) => {
    const admin = await requireAdmin(request);
    const result = (await runWinbackLocked(request.log, { force: true, dry: false })) ?? { status: 'already_running' };
    await audit(admin, 'run_winback', null, { result });
    return result;
  });

  app.post('/v1/admin/email/webhook/rotate', async (request) => {
    const admin = await requireAdmin(request);
    await rotateWebhookSecret(admin.email);
    await audit(admin, 'rotate_email_webhook', null, {});
    return { webhook_url: await webhookUrl() };
  });

  app.post('/v1/admin/email/test', async (request) => {
    const admin = await requireAdmin(request);
    const kind = String((request.body as { kind?: unknown } | null)?.kind ?? 'winback');
    if (!(await sendTest(admin.email, kind))) throw new SaasError(409, 'conflict', 'BREVO_API_KEY is not set on the API.');
    return { sent_to: admin.email, kind };
  });
}
