import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pool } from '../db';
import { secretEquals } from '../app';
import { redis } from '../redis';
import { accountFor } from './credits';
import { requireUser, SaasError } from './session';

/**
 * Telegram match alerts (Pro). POST /v1/telegram/link hands out a t.me deep link carrying a one-time code (stored
 * hashed in Redis for 15 minutes); the user taps Start, Telegram posts "/start <code>" to our webhook, and that chat
 * is linked to the account. "/stop" in the chat or DELETE /v1/telegram/link unlinks it. After each match run
 * (src/saas/matching.ts) every linked Pro user gets the same text as the web push.
 *
 * Env, read at call time: TELEGRAM_ALERTS_BOT_TOKEN and TELEGRAM_ALERTS_BOT_USERNAME (the alerts bot, not the admin
 * TELEGRAM_BOT_TOKEN of src/notify.ts), TELEGRAM_WEBHOOK_SECRET (the webhook's path segment and the secret_token
 * given to setWebhook; unset leaves the webhook at 404).
 */
const bot = () => {
  const token = process.env.TELEGRAM_ALERTS_BOT_TOKEN;
  const username = process.env.TELEGRAM_ALERTS_BOT_USERNAME?.replace(/^@/, '');
  return token && username ? { token, username } : null;
};
const CODE_TTL_SECS = 15 * 60;
const codeKey = (code: string) => `telegram-link:${createHash('sha256').update(code).digest('hex')}`;

export const CONNECTED_TEXT = "Connected. You'll get CareerAgent match alerts here.";
const STOPPED_TEXT = "Disconnected. You won't get CareerAgent alerts here any more. Connect again from Settings on careeragent.fyi.";
const EXPIRED_TEXT = 'This link has expired or was already used. In CareerAgent, open Settings › Notifications and tap Connect again.';
const HELP_TEXT = 'This bot only sends CareerAgent match alerts. Send /stop to disconnect.';

/**
 * Sends each alert to its user's linked chat, one at a time (Telegram allows about 30 messages a second across all
 * chats). A 403 means the user blocked the bot: the link is dropped. Never throws. Returns how many were delivered.
 */
export async function sendTelegramAlerts(alerts: { userId: string; text: string }[], log: FastifyBaseLogger): Promise<number> {
  const b = bot();
  if (!b || !alerts.length) return 0;
  const { rows } = await pool.query('SELECT user_id::text, chat_id::text FROM telegram_links WHERE user_id = ANY($1::uuid[])', [
    alerts.map((a) => a.userId),
  ]);
  const chatOf = new Map(rows.map((r) => [r.user_id, r.chat_id]));
  let sent = 0;
  for (const { userId, text } of alerts) {
    const chatId = chatOf.get(userId);
    if (!chatId) continue;
    try {
      const res = await fetch(`https://api.telegram.org/bot${b.token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // No parse_mode: job titles are sent as plain text, never read as markup.
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) sent++;
      else if (res.status === 403) await pool.query('DELETE FROM telegram_links WHERE user_id = $1 AND chat_id = $2', [userId, chatId]);
      else log.warn({ status: res.status, userId }, 'Telegram alert not delivered');
    } catch (err: any) {
      // Only the reason: the request URL carries the bot token.
      log.warn({ reason: String(err?.message ?? err), userId }, 'Telegram alert not delivered');
    }
    // ponytail: a fixed pause keeps one run near 25 messages a second; a queue if alerts ever outgrow that.
    await sleep(40);
  }
  return sent;
}

export async function telegramRoutes(app: FastifyInstance) {
  app.get('/v1/telegram/link', async (request, reply) => {
    const user = await requireUser(request);
    const { rows } = await pool.query('SELECT username, linked_at FROM telegram_links WHERE user_id = $1', [user.id]);
    reply.header('Cache-Control', 'no-store');
    return { available: Boolean(bot()), linked: Boolean(rows[0]), username: rows[0]?.username ?? null, linked_at: rows[0]?.linked_at ?? null };
  });

  app.post('/v1/telegram/link', async (request) => {
    const user = await requireUser(request);
    if ((await accountFor(user.id)).plan !== 'pro') throw new SaasError(403, 'upgrade_required', 'Telegram alerts need CareerAgent Pro.');
    const b = bot();
    if (!b) throw new SaasError(503, 'unavailable', 'Telegram alerts are not available yet.');
    // 24 base64url characters: within the 64 a /start parameter may carry, all of them allowed there.
    const code = randomBytes(18).toString('base64url');
    await redis.set(codeKey(code), user.id, 'EX', CODE_TTL_SECS);
    return { url: `https://t.me/${b.username}?start=${code}` };
  });

  app.delete('/v1/telegram/link', async (request, reply) => {
    const user = await requireUser(request);
    await pool.query('DELETE FROM telegram_links WHERE user_id = $1', [user.id]);
    return reply.status(204).send();
  });

  // Telegram, not a browser (src/saas/index.ts skips the CSRF check). A reply goes back in the webhook answer itself
  // (Bot API "sendMessage" as the response body), so no outbound call is needed.
  app.post('/v1/telegram/webhook/:secret', async (request, reply) => {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET || '';
    if (
      !secretEquals((request.params as { secret: string }).secret, secret) ||
      !secretEquals(request.headers['x-telegram-bot-api-secret-token'], secret)
    ) {
      return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
    }
    const msg = (request.body as any)?.message;
    const chatId = msg?.chat?.id;
    if (!Number.isSafeInteger(chatId) || msg.chat.type !== 'private' || typeof msg.text !== 'string') return reply.code(204).send();
    const answer = (text: string) => ({ method: 'sendMessage', chat_id: chatId, text });
    const [command, arg] = msg.text.trim().split(/\s+/);

    if (command === '/start') {
      const userId = arg ? await redis.getdel(codeKey(arg)) : null;
      if (!userId) return answer(EXPIRED_TEXT);
      const username = typeof msg.from?.username === 'string' ? msg.from.username.slice(0, 64) : null;
      // One chat, one account: linking it again (another account, or the same one) takes it over.
      await pool.query('DELETE FROM telegram_links WHERE chat_id = $1 AND user_id <> $2', [chatId, userId]);
      await pool.query(
        `INSERT INTO telegram_links (user_id, chat_id, username) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET chat_id = EXCLUDED.chat_id, username = EXCLUDED.username, linked_at = now()`,
        [userId, chatId, username]
      );
      return answer(CONNECTED_TEXT);
    }
    if (command === '/stop') {
      await pool.query('DELETE FROM telegram_links WHERE chat_id = $1', [chatId]);
      return answer(STOPPED_TEXT);
    }
    return answer(HELP_TEXT);
  });
}
