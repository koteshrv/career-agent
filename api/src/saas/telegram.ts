import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { pool } from '../db';
import { secretEquals } from '../app';
import { config } from '../config';
import { checkRateLimit, redis } from '../redis';
import { cleanReason } from './ai';
import { accountFor, entitlementsFor } from './credits';
import { type AlertGroup, dedupeGroups, groupMessages } from './followAlerts';
import { requireUser, SaasError } from './session';

/**
 * Telegram match alerts (Pro). POST /v1/telegram/link hands out a t.me deep link carrying a one-time code (stored
 * hashed in Redis for 15 minutes); the user taps Start, Telegram posts "/start <code>" to our webhook, and that chat
 * is linked to the account. "/stop" in the chat or DELETE /v1/telegram/link unlinks it. After each match run
 * (src/saas/matching.ts) every linked Pro user whose profile has telegram_instant on (the default) gets an instant alert
 * for each new score >= min_score, once per job (telegram_alerts); a 403 marks the link blocked until they connect again.
 *
 * Env, read at call time: TELEGRAM_ALERTS_BOT_TOKEN and TELEGRAM_ALERTS_BOT_USERNAME (the alerts bot, not the admin
 * TELEGRAM_BOT_TOKEN of src/notify.ts), TELEGRAM_WEBHOOK_SECRET (the webhook's path segment and the secret_token
 * given to setWebhook; unset leaves the webhook at 404), TELEGRAM_ALERTS_PER_HOUR (default 10) and TELEGRAM_ALERTS_PER_DAY
 * (default 30): messages per user, a grouped message counts as one.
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

const intEnv = (name: string, fallback: number) => parseInt(process.env[name] ?? '', 10) || fallback;
// ponytail: the 40 ms pause after each send keeps a run near 25 messages a second; a queue if alerts outgrow that.
const GROUP_OVER = 3; // more new matches than this for one user in a run: one grouped message
const GROUP_LISTED = 5;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const httpUrl = (u: unknown) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);
const jobUrl = (id: string) => `${config.webAppUrl}/jobs/${id}`;

export interface AlertJob { job_id: string; title: string; company: string; location: string | null; score: number; reason: string | null; apply_url: string | null }

/**
 * Telegram HTML: everything from a posting is escaped, links are ours or the posting's own http(s) URL.
 * One message per job, or one grouped message past GROUP_OVER jobs: [text, the jobs it covers]. */
export function instantAlertMessages(jobs: AlertJob[]): [string, AlertJob[]][] {
  const dot = (n: number) => (n >= 85 ? '🟢' : n >= 70 ? '🟡' : '⚪'); // strong / good / ok: scannable in a list
  if (jobs.length <= GROUP_OVER) {
    return jobs.map((j): [string, AlertJob[]] => {
      const reason = cut(cleanReason(j.reason), 160);
      return [[
        `${dot(j.score)} <b>${j.score} · ${esc(cut(j.title, 120))}</b>`,
        esc([cut(j.company, 80), j.location && cut(j.location, 80)].filter(Boolean).join(' · ')),
        reason && `<i>${esc(reason)}</i>`,
        `<a href="${esc(jobUrl(j.job_id))}">View and apply</a>`, // one link: the job page has the apply button
      ].filter(Boolean).join('\n'), [j]];
    });
  }
  const best = [...jobs].sort((x, y) => y.score - x.score).slice(0, GROUP_LISTED);
  const more = jobs.length - best.length;
  return [[[
    `<b>${jobs.length} new job matches</b>`,
    ...best.map((j) => `${dot(j.score)} ${j.score} <a href="${esc(jobUrl(j.job_id))}">${esc(cut(j.title, 80))}</a> · ${esc(cut(j.company, 60))}`),
    ...(more > 0 ? [`+${more} more on <a href="${esc(config.webAppUrl)}/jobs">CareerAgent</a>`] : []),
  ].join('\n'), jobs]];
}

type SendResult = 'ok' | 'blocked' | 'failed';

/** One sendMessage. A 403 means the user blocked the bot: the link is kept but marked blocked. Never throws, never logs the token. */
async function sendTo(userId: string, chatId: string, html: string, log: FastifyBaseLogger): Promise<SendResult> {
  const b = bot();
  if (!b) return 'failed';
  try {
    const res = await fetch(`https://api.telegram.org/bot${b.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return 'ok';
    if (res.status === 403) {
      await pool.query('UPDATE telegram_links SET blocked_at = now() WHERE user_id = $1 AND chat_id = $2', [userId, chatId]);
      return 'blocked';
    }
    log.warn({ status: res.status, userId }, 'Telegram alert not delivered');
  } catch (err: any) {
    // Only the reason: the request URL carries the bot token.
    log.warn({ reason: String(err?.message ?? err), userId }, 'Telegram alert not delivered');
  }
  return 'failed';
}

const underLimits = async (userId: string) => {
  try {
    return (await checkRateLimit(userId, intEnv('TELEGRAM_ALERTS_PER_HOUR', 10), 3600, 'tg-alert-hour'))
      && (await checkRateLimit(userId, intEnv('TELEGRAM_ALERTS_PER_DAY', 30), 86400, 'tg-alert-day'));
  } catch { return true; } // Redis down: the dedupe table still bounds it to one message per run
};

/**
 * Instant alerts after a match run: `alerts` are the Pro users with a new score at or above min_score and instant
 * alerts on. Per user: jobs already in telegram_alerts are dropped, then one message (a grouped one past GROUP_OVER).
 * Over the hourly/daily message limit the alert is skipped, not queued. Sent jobs are recorded after the send. One user at
 * a time (Telegram allows about 30 messages a second across all chats). Never throws; returns messages delivered.
 */
export async function sendInstantAlerts(
  alerts: { userId: string; jobIds?: string[]; jobs?: AlertJob[] }[],
  log: FastifyBaseLogger
): Promise<number> {
  if (!bot() || !alerts.length) return 0;
  let sent = 0;
  for (const { userId, jobIds, jobs: providedJobs } of alerts) {
    try {
      if (!entitlementsFor((await accountFor(userId)).plan).includes('instant_alerts')) continue;
      const { rows: link } = await pool.query('SELECT chat_id::text FROM telegram_links WHERE user_id = $1 AND blocked_at IS NULL', [userId]);
      if (!link[0]) continue;
      let jobs: AlertJob[];
      if (providedJobs && providedJobs.length) {
        const { rows: already } = await pool.query<{ job_id: string }>(
          'SELECT job_id::text FROM telegram_alerts WHERE user_id = $1 AND job_id = ANY($2::uuid[])',
          [userId, providedJobs.map((j) => j.job_id)]
        );
        const alreadySet = new Set(already.map((r) => r.job_id));
        jobs = providedJobs.filter((j) => !alreadySet.has(j.job_id));
      } else if (jobIds && jobIds.length) {
        const { rows } = await pool.query<AlertJob>(
          `SELECT s.job_id::text, j.title, j.company, j.location, s.score, COALESCE(s.reason, s.verdict) AS reason, j.apply_url
           FROM user_job_scores s JOIN jobs j ON j.id = s.job_id
           WHERE s.user_id = $1 AND s.job_id = ANY($2::uuid[]) AND j.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM telegram_alerts a WHERE a.user_id = s.user_id AND a.job_id = s.job_id)
           ORDER BY s.score DESC, s.scored_at DESC`,
          [userId, jobIds]
        );
        jobs = rows;
      } else {
        continue;
      }
      for (const [text, covered] of instantAlertMessages(jobs)) {
        if (!(await underLimits(userId))) break;
        const result = await sendTo(userId, link[0].chat_id, text, log);
        if (result === 'blocked') { log.info({ userId }, 'Telegram bot blocked: instant alerts off until reconnected'); break; }
        if (result !== 'ok') break;
        sent++;
        // Jobs a grouped message only counted ("+N more") are recorded too: they are not alerted again.
        await pool.query(
          'INSERT INTO telegram_alerts (user_id, job_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING',
          [userId, covered.map((j) => j.job_id)]
        );
        log.info({ userId, jobs: covered.length }, 'Telegram instant alert sent');
        await sleep(40);
      }
    } catch (err: any) {
      log.warn({ reason: String(err?.message ?? err), userId }, 'Telegram instant alert failed');
    }
  }
  return sent;
}

/**
 * Follow / saved-search alerts for one Pro user (src/saas/alerts.ts runFollowAlerts): jobs already in telegram_alerts
 * (match alerts too) or in an earlier group of this call are dropped, then each group goes out in messages of at most
 * ALERT_BATCH jobs, under the same hourly/daily message caps as sendInstantAlerts. Returns the ids of the groups
 * that are finished (all sent, or nothing new): the caller moves only those watermarks, so a group cut short by a cap
 * or a failed send is looked at again next tick. Never throws.
 */
export async function sendFollowAlerts(userId: string, groups: AlertGroup[], log: FastifyBaseLogger): Promise<Set<string>> {
  const done = new Set<string>();
  try {
    if (!bot()) return done;
    if (!entitlementsFor((await accountFor(userId)).plan).includes('instant_alerts')) return done;
    const { rows: link } = await pool.query('SELECT chat_id::text FROM telegram_links WHERE user_id = $1 AND blocked_at IS NULL', [userId]);
    if (!link[0]) return done;
    const ids = groups.flatMap((g) => g.jobs.map((j) => j.job_id));
    const { rows: already } = ids.length
      ? await pool.query<{ job_id: string }>('SELECT job_id::text FROM telegram_alerts WHERE user_id = $1 AND job_id = ANY($2::uuid[])', [userId, ids])
      : { rows: [] as { job_id: string }[] };
    let stopped = false;
    for (const g of dedupeGroups(groups, new Set(already.map((r) => r.job_id)))) {
      let complete: boolean = !stopped;
      if (!stopped) {
        for (const [text, covered] of groupMessages(g, config.webAppUrl)) {
          if (!(await underLimits(userId))) { stopped = complete = false; break; }
          const result = await sendTo(userId, link[0].chat_id, text, log);
          if (result !== 'ok') { stopped = complete = false; break; }
          await pool.query(
            'INSERT INTO telegram_alerts (user_id, job_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING',
            [userId, covered.map((j) => j.job_id)]
          );
          log.info({ userId, jobs: covered.length, kind: g.kind }, 'Telegram follow alert sent');
          await sleep(40);
        }
      }
      if (complete) done.add(g.id);
    }
  } catch (err: any) {
    log.warn({ reason: String(err?.message ?? err), userId }, 'Telegram follow alert failed');
  }
  return done;
}

export async function telegramRoutes(app: FastifyInstance) {
  app.get('/v1/telegram/link', async (request, reply) => {
    const user = await requireUser(request);
    const { rows } = await pool.query('SELECT username, linked_at, blocked_at FROM telegram_links WHERE user_id = $1', [user.id]);
    reply.header('Cache-Control', 'no-store');
    return { available: Boolean(bot()), linked: Boolean(rows[0]), blocked: Boolean(rows[0]?.blocked_at), username: rows[0]?.username ?? null, linked_at: rows[0]?.linked_at ?? null };
  });

  app.post('/v1/telegram/link', async (request) => {
    const user = await requireUser(request);
    if (!entitlementsFor((await accountFor(user.id)).plan).includes('instant_alerts')) {
      throw new SaasError(403, 'upgrade_required', 'Telegram alerts need CareerAgent Pro.');
    }
    const b = bot();
    if (!b) throw new SaasError(503, 'unavailable', 'Telegram alerts are not available yet.');
    // 24 base64url characters: within the 64 a /start parameter may carry, all of them allowed there.
    const code = randomBytes(18).toString('base64url');
    await redis.set(codeKey(code), user.id, 'EX', CODE_TTL_SECS);
    return { url: `https://t.me/${b.username}?start=${code}` };
  });

  // "Send test alert": one message to the linked chat, not counted against the alert limits (5 an hour).
  app.post('/v1/telegram/test', async (request, reply) => {
    const user = await requireUser(request);
    if (!entitlementsFor((await accountFor(user.id)).plan).includes('instant_alerts')) {
      throw new SaasError(403, 'upgrade_required', 'Telegram alerts need CareerAgent Pro.');
    }
    const { rows } = await pool.query('SELECT chat_id::text, blocked_at FROM telegram_links WHERE user_id = $1', [user.id]);
    if (!rows[0]) throw new SaasError(409, 'not_linked', 'Connect Telegram first.');
    if (rows[0].blocked_at) throw new SaasError(409, 'telegram_blocked', 'Telegram blocked the bot. Connect again to get alerts.');
    if (!(await checkRateLimit(user.id, 5, 3600, 'tg-test').catch(() => true))) throw new SaasError(429, 'rate_limited', 'Try again in a bit.');
    const r = await sendTo(user.id, rows[0].chat_id, '<b>Test alert</b>\nThis is how a new job match will look. Nothing to do here.', request.log);
    if (r === 'blocked') throw new SaasError(409, 'telegram_blocked', 'Telegram blocked the bot. Connect again to get alerts.');
    if (r !== 'ok') throw new SaasError(502, 'upstream_error', 'Telegram did not accept the message. Try again.');
    return reply.status(204).send();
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
         ON CONFLICT (user_id) DO UPDATE SET chat_id = EXCLUDED.chat_id, username = EXCLUDED.username, linked_at = now(), blocked_at = NULL`,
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
