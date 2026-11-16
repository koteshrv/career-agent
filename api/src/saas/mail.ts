import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { isValidUuid, secretEquals } from '../app';
import { recordCron } from '../cronRuns';
import { cronAuthorized, withRunLock } from './matching';
import { maskEmail } from './email';

/**
 * Welcome and win-back email through Brevo (BREVO_API_KEY, sender MAIL_FROM on an authenticated subdomain). Sign-in codes stay
 * on Resend (email.ts). Every send is a row in email_log (migration 0087) that Brevo's webhook then updates with opens, clicks and
 * bounces; "came back" is read from sessions / product_events after sent_at. Unsubscribes, hard bounces and spam complaints set
 * users.email_opt_out_at and stop all of it. The win-back schedule is the 'email' row of app_settings, edited in the admin dashboard.
 *
 * POST /v1/cron/winback (hourly timer): sends only in the configured IST hour, and when winback_enabled. With winback_dry_run
 * it only reports who it would mail.
 */
export interface EmailSettings {
  welcome_enabled: boolean;
  winback_enabled: boolean;
  winback_dry_run: boolean;
  first_after_days: number; // days without activity before win-back 1
  second_after_days: number; // days without activity before win-back 2 (after 1 was sent and ignored)
  min_gap_days: number; // no two non-welcome emails closer than this
  send_hour_ist: number; // 0-23
  daily_cap: number; // win-back emails per rolling 24 h
}
export const DEFAULT_SETTINGS: EmailSettings = {
  welcome_enabled: true, winback_enabled: false, winback_dry_run: true,
  first_after_days: 3, second_after_days: 7, min_gap_days: 4, send_hour_ist: 10, daily_cap: 30,
};
const WINBACK_LOCK = 727280; // matching 727275/6, digest 727277, alerts 727278, rank 727279
const WINDOW_DAYS = 30; // users quiet for longer than this are left alone

export async function getEmailSettings(): Promise<EmailSettings> {
  const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key = 'email'`);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}) };
}

const int = (v: unknown, lo: number, hi: number, what: string) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
};
/** Validates a PUT body (any subset of the settings). Throws Error with a user-facing message. */
export function validateEmailSettings(body: unknown): Partial<EmailSettings> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Body must be an object.');
  const b = body as Record<string, unknown>;
  const out: Partial<EmailSettings> = {};
  for (const k of Object.keys(b)) {
    if (!(k in DEFAULT_SETTINGS)) throw new Error(`Unknown setting "${k}".`);
    const key = k as keyof EmailSettings;
    if (typeof DEFAULT_SETTINGS[key] === 'boolean') {
      if (typeof b[k] !== 'boolean') throw new Error(`${k} must be true or false.`);
      (out as any)[k] = b[k];
    } else {
      const [lo, hi] = key === 'send_hour_ist' ? [0, 23] : key === 'daily_cap' ? [0, 250] : [1, 30];
      (out as any)[k] = int(b[k], lo, hi, k);
    }
  }
  return out;
}
export async function saveEmailSettings(patch: Partial<EmailSettings>, by: string): Promise<EmailSettings> {
  const next = { ...(await getEmailSettings()), ...patch };
  if (next.second_after_days <= next.first_after_days) throw new Error('second_after_days must be larger than first_after_days.');
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_by) VALUES ('email', $1::jsonb, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [JSON.stringify(next), by]
  );
  return next;
}

// ---------------------------------------------------------------- tokens

const secret = () => process.env.DIGEST_SECRET || config.jwtSecret;
const sign = (what: string) => createHmac('sha256', secret()).update(what).digest('base64url');
const unsubToken = (userId: string) => `${userId}.${sign(`mail-unsubscribe:${userId}`)}`;
export function verifyUnsubToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const [userId, sig, extra] = token.split('.');
  if (extra !== undefined || !isValidUuid(userId) || !secretEquals(sig, sign(`mail-unsubscribe:${userId}`))) return null;
  return userId.toLowerCase();
}
export const unsubUrl = (userId: string) => `${config.publicApiUrl}/v1/email/unsubscribe?token=${encodeURIComponent(unsubToken(userId))}`;
/** The URL to give Brevo as its webhook target (secret in the query; Brevo cannot sign). */
export const webhookUrl = () => `${config.publicApiUrl}/v1/email/webhook?key=${sign('brevo-webhook')}`;

// ---------------------------------------------------------------- content

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const link = (path: string, campaign: string) => {
  const u = new URL(path, `${config.webAppUrl}/`);
  u.searchParams.set('utm_source', 'email'); u.searchParams.set('utm_medium', 'email'); u.searchParams.set('utm_campaign', campaign);
  return u.toString();
};

export interface Content { subject: string; html: string; text: string }
interface Block { h?: string; p: string[]; button?: [string, string]; list?: [string, string][] }

/** One plain layout, text-first: a small logo, headings, paragraphs, a button, and the unsubscribe line. */
function render(subject: string, preheader: string, blocks: Block[], unsub: string): Content {
  const font = 'font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  const html = blocks.map((b) => [
    b.h ? `<h2 style="margin:24px 0 8px;font-size:18px;color:#111827">${esc(b.h)}</h2>` : '',
    ...b.p.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#374151">${p}</p>`),
    b.list ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px">${b.list.map(([t, d]) =>
      `<tr><td style="padding:6px 0;font-size:15px;line-height:1.5;color:#374151"><strong style="color:#111827">${esc(t)}</strong><br>${d}</td></tr>`).join('')}</table>` : '',
    b.button ? `<p style="margin:16px 0 20px"><a href="${esc(b.button[1])}" style="display:inline-block;padding:11px 20px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:600">${esc(b.button[0])}</a></p>` : '',
  ].join('')).join('');
  const page = `<!doctype html><html><body style="margin:0;padding:0;background:#f3f4f6;${font}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px"><tr><td style="padding:28px 28px 20px">
<p style="margin:0 0 4px;font-size:16px;font-weight:700;color:#111827"><img src="${config.webAppUrl}/icon-192.png" width="24" height="24" alt="" style="vertical-align:middle;border-radius:5px"> CareerAgent</p>
${html}
<p style="margin:24px 0 0;padding-top:14px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280">You are getting this because you signed in to CareerAgent. Just reply if you have a question; a person reads it.<br><a href="${esc(unsub)}" style="color:#6b7280">Stop these emails</a></p>
</td></tr></table></td></tr></table></body></html>`;
  const strip = (s: string) => s.replace(/<[^>]+>/g, '');
  const text = [
    'CareerAgent', '',
    ...blocks.flatMap((b) => [
      ...(b.h ? [b.h.toUpperCase()] : []),
      ...b.p.map(strip),
      ...(b.list ?? []).map(([t, d]) => `- ${t}: ${strip(d)}`),
      ...(b.button ? [`${b.button[0]}: ${b.button[1]}`] : []), '',
    ]),
    '--', 'You are getting this because you signed in to CareerAgent. Reply with any question.', `Stop these emails: ${unsub}`,
  ].join('\n');
  return { subject, html: page, text };
}

export function welcomeContent(name: string | null, unsub: string): Content {
  const first = name?.trim().split(/\s+/)[0];
  const c = 'welcome';
  return render('Welcome to CareerAgent', 'What it does, and the one thing to do first.', [
    { p: [`${first ? `Hi ${esc(first)}, w` : 'W'}elcome. CareerAgent finds jobs straight from company career sites, scores them against your resume, and helps you apply, with you pressing Submit every time.`],
      button: ['Add your resume', link('/profile', c)] },
    { h: 'What you can do', p: [], list: [
      ['Jobs from the source', 'Postings come from company career sites and their hiring systems, not job boards. Each one links to the employer and shows when we last saw it; closed roles leave the feed.'],
      ['A score and a reason for every job', 'Add your resume and each job is scored against your skills, target roles and experience, with the skills you match and the ones missing.'],
      ['Autofill with the Chrome extension', `Fills the application form on 30+ hiring systems (Workday, Greenhouse, Lever, Taleo and more) and stops. Nothing is sent in your name until you press Submit. <a href="${link('/extension', c)}" style="color:#2563eb">Get the extension</a>`],
      ['Drafts from your resume', 'Cover letters and screening answers come from your profile and the posting. You edit them first.'],
      ['A tracker for the whole search', 'Save a job from LinkedIn, Naukri or any careers page and follow it through to an offer.'],
      ['Alerts on Telegram', 'New matches reach you as they appear. An AI model reads your profile and each job to write the score and reason. Alerts are on paid plans.'],
    ] },
    { p: ['Searching is free, and so are the tracker and a few AI credits. Paid plans are 30-day passes: one-time payments, nothing renews by itself.'],
      button: ['See today’s jobs', link('/jobs', c)] },
    { p: ['Your resume is never sold, and deleting your account deletes it all.'] },
  ], unsub);
}

export interface Match { id: string; title: string; company: string; score: number }
export function winbackContent(stage: 1 | 2, matches: Match[], unsub: string): Content {
  const c = `winback_${stage}`;
  const list = matches.map((m) => [`${m.score} · ${m.title}`, `${esc(m.company)} · <a href="${link(`/jobs/${m.id}`, c)}" style="color:#2563eb">View and apply</a>`] as [string, string]);
  if (matches.length) {
    return render(
      stage === 1 ? `${matches.length === 1 ? 'A job match is' : `${matches.length} job matches are`} waiting on CareerAgent` : 'Still open: your best CareerAgent matches',
      'Scored against your profile.',
      [
        { p: [stage === 1 ? 'Since you last visited, these are the best fits for your profile:' : 'These matches are still open:'], list },
        { p: [], button: ['See all your matches', link('/jobs', c)] },
      ], unsub);
  }
  return render(
    stage === 1 ? 'Pick up your job search where you left off' : 'New jobs are posted every day on CareerAgent',
    'Add your resume and every job gets a score.',
    [
      { p: ['Jobs from company career sites are added every day. Add your resume and each one gets a score and a reason, so you can pick the few worth your evening.'],
        button: ['Add your resume', link('/profile', c)] },
      { p: ['Reply to this email if something was missing or confusing; a person reads it.'] },
    ], unsub);
}

// ---------------------------------------------------------------- sending

/** Brevo transactional API. Returns the message id, or null when no key is set (nothing is sent). Throws on a failed send. */
async function brevo(to: string, c: Content, unsub: string, tag: string): Promise<string | null> {
  if (!config.brevoApiKey) return null;
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'CareerAgent', email: config.mailFrom }, replyTo: { email: config.emailReplyTo },
      to: [{ email: to }], subject: c.subject, htmlContent: c.html, textContent: c.text, tags: [tag],
      headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Brevo responded ${res.status}`);
  return ((await res.json()) as { messageId?: string }).messageId ?? 'unknown';
}

async function deliver(u: { id: string; email: string }, campaign: string, c: Content, unsub: string): Promise<boolean> {
  const id = await brevo(u.email, c, unsub, campaign);
  if (id === null) return false;
  await pool.query('INSERT INTO email_log (user_id, campaign, provider_id) VALUES ($1, $2, $3)', [u.id, campaign, id]);
  return true;
}

/** Fire and forget from sign-up: never throws, sends once per user. */
export async function sendWelcome(userId: string, log: { warn: (o: object, m: string) => void } = { warn: (o, m) => console.warn(m, o) }): Promise<void> {
  try {
    if (!config.brevoApiKey || !(await getEmailSettings()).welcome_enabled) return;
    const { rows } = await pool.query(
      `SELECT id, email, name FROM users u WHERE id = $1 AND deleted_at IS NULL AND email_verified AND email_opt_out_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM email_log l WHERE l.user_id = u.id AND l.campaign = 'welcome')`, [userId]);
    if (!rows[0]) return;
    const unsub = unsubUrl(userId);
    await deliver(rows[0], 'welcome', welcomeContent(rows[0].name, unsub), unsub);
  } catch (err) {
    log.warn({ err, userId }, 'Welcome email failed');
  }
}

/** The admin's "send me a test": real content, sample matches, sent to the admin's own address and not logged. */
export async function sendTest(to: string, kind: string): Promise<boolean> {
  const unsub = `${config.publicApiUrl}/v1/email/unsubscribe`;
  const sample: Match[] = [
    { id: '00000000-0000-0000-0000-000000000000', title: 'Senior Backend Engineer', company: 'Example Co', score: 88 },
    { id: '00000000-0000-0000-0000-000000000001', title: 'Product Engineer', company: 'Sample Labs', score: 81 },
  ];
  const c = kind === 'welcome' ? welcomeContent('Test', unsub)
    : kind === 'winback_2' ? winbackContent(2, sample, unsub)
    : kind === 'winback_plain' ? winbackContent(1, [], unsub)
    : winbackContent(1, sample, unsub);
  return (await brevo(to, { ...c, subject: `[test] ${c.subject}` }, unsub, 'test')) !== null;
}

// ---------------------------------------------------------------- win-back

interface Candidate { id: string; email: string; stage: 1 | 2 }

async function candidates(s: EmailSettings, limit: number): Promise<Candidate[]> {
  const { rows } = await pool.query(
    `WITH act AS (
       SELECT u.id, u.email, GREATEST(u.created_at,
         COALESCE((SELECT max(last_seen_at) FROM sessions x WHERE x.user_id = u.id), u.created_at),
         COALESCE((SELECT max(at) FROM product_events e WHERE e.user_id = u.id), u.created_at)) AS last_active
       FROM users u
       WHERE u.deleted_at IS NULL AND u.email_verified AND u.email_opt_out_at IS NULL AND u.email NOT LIKE '%@invalid'
     )
     SELECT a.id, a.email, CASE WHEN w1.at IS NULL THEN 1 ELSE 2 END AS stage
     FROM act a
     LEFT JOIN LATERAL (SELECT max(sent_at) AS at FROM email_log WHERE user_id = a.id AND campaign = 'winback_1') w1 ON true
     WHERE a.last_active < now() - $1::int * interval '1 day'
       AND a.last_active > now() - $2::int * interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM email_log l WHERE l.user_id = a.id AND l.campaign = 'winback_2')
       AND NOT EXISTS (SELECT 1 FROM email_log l WHERE l.user_id = a.id AND l.campaign <> 'welcome' AND l.sent_at > now() - $3::int * interval '1 day')
       AND (w1.at IS NULL OR (a.last_active < w1.at AND a.last_active < now() - $4::int * interval '1 day'))
     ORDER BY a.last_active DESC LIMIT $5`,
    [s.first_after_days, WINDOW_DAYS, s.min_gap_days, s.second_after_days, limit]
  );
  return rows.map((r) => ({ id: r.id, email: r.email, stage: Number(r.stage) as 1 | 2 }));
}

async function topMatches(userId: string): Promise<Match[]> {
  const { rows } = await pool.query(
    `SELECT j.id, left(j.title, 90) AS title, j.company, s.score
     FROM user_job_scores s JOIN jobs j ON j.id = s.job_id
     WHERE s.user_id = $1 AND s.source = 'match' AND s.score >= 70 AND j.status = 'active' AND j.is_flagged = false
     ORDER BY s.score DESC, s.scored_at DESC LIMIT 3`, [userId]);
  return rows;
}

/** IST is UTC+5:30: the hour a send "at 10" means, rounding the half hour up. */
const istHour = (d = new Date()) => (d.getUTCHours() + 5 + (d.getUTCMinutes() >= 30 ? 1 : 0)) % 24;

/** `force`: ignore the enabled switch and the send hour (the admin's "preview" and "run now"). `dry`: report, send nothing. */
export async function runWinback(log: FastifyBaseLogger, opts: { force?: boolean; dry?: boolean } = {}) {
  const s = await getEmailSettings();
  if (!opts.force && !s.winback_enabled) return { skipped: 'disabled' };
  if (!opts.force && istHour() !== s.send_hour_ist) return { skipped: 'not the send hour' };
  const dry = opts.dry ?? s.winback_dry_run;
  const { rows: used } = await pool.query(`SELECT count(*)::int AS n FROM email_log WHERE campaign LIKE 'winback%' AND sent_at > now() - interval '24 hours'`);
  const room = Math.max(0, s.daily_cap - used[0].n);
  const list = await candidates(s, dry ? Math.max(room, 50) : room);
  if (dry) return { dry: true, room, would_send: list.length, sample: list.slice(0, 20).map((c) => ({ to: maskEmail(c.email), stage: c.stage })) };
  let sent = 0, failed = 0;
  for (const u of list) {
    try {
      const unsub = unsubUrl(u.id);
      if (await deliver(u, `winback_${u.stage}`, winbackContent(u.stage, await topMatches(u.id), unsub), unsub)) sent++;
    } catch (err) { failed++; log.warn({ err, userId: u.id }, 'Win-back email failed'); }
    await sleep(300);
  }
  if (list.length) log.info({ sent, failed }, 'Win-back run finished');
  return { sent, failed, room };
}
export const runWinbackLocked = (log: FastifyBaseLogger, opts?: { force?: boolean; dry?: boolean }) =>
  withRunLock(WINBACK_LOCK, () => recordCron('winback', () => runWinback(log, opts)));

// ---------------------------------------------------------------- stats

/** Per campaign: sent, opened, clicked, came back within 7 days of the send, unsubscribed/bounced. */
export async function campaignStats() {
  const { rows } = await pool.query(
    `SELECT l.campaign, count(*)::int AS sent, count(l.opened_at)::int AS opened, count(l.clicked_at)::int AS clicked,
       count(*) FILTER (WHERE l.status <> 'sent')::int AS bounced_or_out,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = l.user_id AND s.last_seen_at > l.sent_at AND s.last_seen_at < l.sent_at + interval '7 days')
                        OR EXISTS (SELECT 1 FROM product_events e WHERE e.user_id = l.user_id AND e.at > l.sent_at AND e.at < l.sent_at + interval '7 days'))::int AS returned,
       max(l.sent_at) AS last_sent
     FROM email_log l WHERE l.sent_at > now() - interval '90 days' GROUP BY l.campaign ORDER BY l.campaign`);
  return rows;
}

// ---------------------------------------------------------------- routes

const page = (reply: FastifyReply, status: number, body: string) =>
  reply.code(status).type('text/html; charset=utf-8').header('Cache-Control', 'no-store')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>CareerAgent</title>${body}`);

const OUT = new Set(['hard_bounce', 'spam', 'complaint', 'blocked', 'invalid_email', 'unsubscribed']);

export async function mailRoutes(app: FastifyInstance) {
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    raw.post('/v1/cron/winback', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await runWinbackLocked(request.log);
      if (!result) return reply.code(409).send({ error: 'A win-back run is already in progress.', code: 'conflict' });
      return result;
    });

    // GET only shows a button (link scanners follow every GET); the POST is the RFC 8058 one-click target.
    raw.get('/v1/email/unsubscribe', async (request, reply) => {
      if (!verifyUnsubToken((request.query as any)?.token)) return page(reply, 404, '<p>This link is not valid.</p>');
      return page(reply, 200, '<form method="post"><p>Stop CareerAgent emails (welcome and reminders)?</p><button type="submit">Unsubscribe</button></form>');
    });
    raw.post('/v1/email/unsubscribe', async (request, reply) => {
      const userId = verifyUnsubToken((request.query as any)?.token);
      if (!userId) return page(reply, 404, '<p>This link is not valid.</p>');
      await pool.query('UPDATE users SET email_opt_out_at = COALESCE(email_opt_out_at, now()) WHERE id = $1', [userId]);
      return page(reply, 200, '<p>Done. You will not get these emails any more. Sign-in codes and anything you set up yourself, like job alerts, are not affected.</p>');
    });

    // Brevo's transactional webhook: opened, click, hard_bounce, spam, ... one object (or an array) per call.
    raw.post('/v1/email/webhook', async (request, reply) => {
      if (!secretEquals((request.query as any)?.key, sign('brevo-webhook'))) return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
      let body: unknown;
      try { body = JSON.parse((request.body as Buffer).toString('utf8')); } catch { return reply.code(400).send({ error: 'Bad JSON.' }); }
      for (const e of (Array.isArray(body) ? body : [body]) as Record<string, any>[]) {
        const ev = String(e?.event ?? ''); const mid = typeof e?.['message-id'] === 'string' ? e['message-id'] : null;
        if (mid && (ev === 'opened' || ev === 'unique_opened' || ev === 'proxy_open'))
          await pool.query('UPDATE email_log SET opened_at = COALESCE(opened_at, now()) WHERE provider_id = $1', [mid]);
        else if (mid && ev === 'click')
          await pool.query('UPDATE email_log SET clicked_at = COALESCE(clicked_at, now()), opened_at = COALESCE(opened_at, now()) WHERE provider_id = $1', [mid]);
        else if (OUT.has(ev)) {
          if (mid) await pool.query(`UPDATE email_log SET status = $2 WHERE provider_id = $1`, [mid, ev]);
          if (typeof e.email === 'string')
            await pool.query('UPDATE users SET email_opt_out_at = COALESCE(email_opt_out_at, now()) WHERE email = lower($1)', [e.email]);
        }
      }
      return { ok: true };
    });
  });
}
