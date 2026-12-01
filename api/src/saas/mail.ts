import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { isValidUuid, secretEquals } from '../app';
import { recordCron } from '../cronRuns';
import { cronAuthorized, withRunLock } from './matching';
import { maskEmail } from './email';
import { normalizeCompanyKey } from '../logos';
import { VALIDITY_DAYS } from './pricing';
import { planCredits } from './credits';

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
  pass_enabled: boolean; // "your pass is active" mail
  expiry_enabled: boolean; // "your pass ends soon" mail
  expiry_days: number; // days before a pass ends
  winback_enabled: boolean;
  winback_dry_run: boolean;
  first_after_days: number; // days without activity before win-back 1
  second_after_days: number; // days without activity before win-back 2 (after 1 was sent and ignored)
  min_gap_days: number; // no two non-welcome emails closer than this
  send_hour_ist: number; // 0-23
  daily_cap: number; // win-back emails per rolling 24 h
}
export const DEFAULT_SETTINGS: EmailSettings = {
  welcome_enabled: true, pass_enabled: true, expiry_enabled: true, expiry_days: 3, winback_enabled: false, winback_dry_run: true,
  first_after_days: 3, second_after_days: 7, min_gap_days: 4, send_hour_ist: 10, daily_cap: 30,
};
const WINBACK_LOCK = 727280;
const LIFECYCLE_LOCK = 727281; // matching 727275/6, digest 727277, alerts 727278, rank 727279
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
/** The webhook secret lives in app_settings so the admin can rotate it (the old URL then stops working). Made on first use. */
export async function webhookSecret(): Promise<string> {
  await pool.query(`INSERT INTO app_settings (key, value) VALUES ('email_webhook', $1::jsonb) ON CONFLICT (key) DO NOTHING`, [JSON.stringify({ secret: randomBytes(24).toString('base64url') })]);
  return (await pool.query(`SELECT value->>'secret' AS s FROM app_settings WHERE key = 'email_webhook'`)).rows[0].s;
}
export async function rotateWebhookSecret(by: string): Promise<void> {
  await pool.query(`INSERT INTO app_settings (key, value, updated_by) VALUES ('email_webhook', $1::jsonb, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [JSON.stringify({ secret: randomBytes(24).toString('base64url') }), by]);
}
/** The URL to give Brevo as its webhook target (secret in the query; Brevo cannot sign). */
export const webhookUrl = async () => `${config.publicApiUrl}/v1/email/webhook?key=${await webhookSecret()}`;

// ---------------------------------------------------------------- content

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const link = (path: string, campaign: string) => {
  const u = new URL(path, `${config.webAppUrl}/`);
  u.searchParams.set('utm_source', 'email'); u.searchParams.set('utm_medium', 'email'); u.searchParams.set('utm_campaign', campaign);
  return u.toString();
};

export interface Content { subject: string; html: string; text: string }
interface Block { h?: string; p: string[]; button?: [string, string]; list?: [string, string, string?][]; raw?: string }
// ?v= busts Gmail's image-proxy cache: bump it when an asset changes.
const asset = (f: string) => `${config.publicApiUrl}/v1/email/assets/${f}?v=2`;

/** One plain layout, text-first: a small logo, headings, paragraphs, a button, and the unsubscribe line. */
function render(subject: string, preheader: string, blocks: Block[], unsub: string): Content {
  // Google Sans, as on the site: Apple Mail and iOS load it from the face below; Gmail and Outlook ignore web fonts and use the system sans.
  const font = "font-family:'Google Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const html = blocks.map((b) => [
    b.h ? `<h2 style="margin:24px 0 8px;font-size:18px;color:#111827">${esc(b.h)}</h2>` : '',
    ...b.p.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#374151">${p}</p>`),
    b.raw ?? '',
    b.list ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px">${b.list.map(([t, d, icon]) =>
      `<tr>${icon ? `<td width="44" valign="top" style="padding:8px 0">${icon}</td>` : ''}<td style="padding:6px 0;font-size:15px;line-height:1.5;color:#374151"><strong style="color:#111827">${esc(t)}</strong><br>${d}</td></tr>`).join('')}</table>` : '',
    b.button ? `<p style="margin:16px 0 20px"><a href="${esc(b.button[1])}" style="display:inline-block;padding:11px 20px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:600">${esc(b.button[0])}</a></p>` : '',
  ].join('')).join('');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<style>@font-face{font-family:'Google Sans';font-style:normal;font-weight:100 900;src:url(${asset('google-sans.woff2')}) format('woff2')}</style></head><body style="margin:0;padding:0;background:#f3f4f6;${font}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:8px"><tr><td style="padding:28px 28px 20px">
<p style="margin:0 0 4px;font-size:18px;font-weight:500;letter-spacing:-0.2px;color:#111827"><img src="${asset('logo.png')}" width="28" height="28" alt="" bgcolor="#ffffff" style="vertical-align:middle;border-radius:6px;background:#ffffff"> <span style="color:#6b7280">career</span><strong style="font-weight:600;color:#111827">agent</strong><span style="color:#6b7280">.fyi</span></p>
${html}
<p style="margin:24px 0 0;padding-top:14px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280">You are getting this because you signed in to CareerAgent. Reply to this email any time; I read every one.<br><a href="${esc(unsub)}" style="color:#6b7280">Stop these emails</a></p>
</td></tr></table></td></tr></table></body></html>`;
  const strip = (s: string) => s.replace(/<[^>]+>/g, '');
  const text = [
    'careeragent.fyi', '',
    ...blocks.flatMap((b) => [
      ...(b.h ? [b.h.toUpperCase()] : []),
      ...b.p.map(strip),
      ...(b.list ?? []).map(([t, d]) => `- ${t}: ${strip(d)}`),
      ...(b.button ? [`${b.button[0]}: ${b.button[1]}`] : []), '',
    ]),
    '--', 'You are getting this because you signed in to CareerAgent. Reply any time; I read every one.', `Stop these emails: ${unsub}`,
  ].join('\n');
  return { subject, html: page, text };
}

export interface PassInfo { plan: 'plus' | 'pro'; ends: Date; paid: boolean; credits?: number | null }
const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const planName = (p: PassInfo['plan']) => (p === 'plus' ? 'Plus' : 'Pro');
/** What a pass unlocks, from the same plan tables the app uses. */
const unlocks = (pass: PassInfo): [string, string][] => [
  [`${planCredits(pass.plan, pass.credits)} AI credits`, 'Spend them on job evaluations, cover letter and answer drafts, tailored resumes and the extension’s answers.'],
  ...(pass.plan === 'pro' ? [['Instant job alerts on Telegram', 'New matches reach you as they appear. An AI model reads your profile and each job to write the score and reason.'] as [string, string]] : []),
  ['No renewal', `The pass runs ${VALIDITY_DAYS} days from the day it started and ends on ${day(pass.ends)}. Nothing renews by itself.`],
];
const passBlocks = (pass: PassInfo, c: string): Block[] => [
  { h: `Your ${planName(pass.plan)} pass is active until ${day(pass.ends)}`, p: [pass.paid ? 'Thank you. Here is what it unlocks:' : 'It is already on your account. Here is what it unlocks:'], list: unlocks(pass) },
  { p: [], button: ['Start with your matches', link('/jobs', c)] },
  { p: ['If anything about it does not work the way you expect, reply and tell me.'] },
];
const firstName = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

export function welcomeContent(name: string | null, unsub: string): Content {
  const first = firstName(name);
  const c = 'welcome';
  const pic = (f: string, w: number, alt: string) => `<p style="margin:4px 0 16px"><img src="${asset(f)}" width="${w}" alt="${alt}" style="display:block;width:100%;max-width:${w}px;height:auto;border:1px solid #e5e7eb;border-radius:8px"></p>`;
  const shot = pic('jobs.png', 504, 'A CareerAgent job list: each job has a score and a line on the skills you match and the ones you are missing');
  const demo = pic('autofill.gif', 504, 'The CareerAgent extension filling a job application form, then stopping before Submit');
  const drafts = pic('drafts.png', 504, 'The CareerAgent drafts page: a resume tailored to one job, shown as a PDF preview');
  const a = (path: string, t: string) => `<a href="${link(path, c)}" style="color:#2563eb">${t}</a>`;
  return render('Welcome to CareerAgent', 'A short note from me, and three things to try first.', [
    { p: [...(first ? [`Hi ${esc(first)},`] : []), 'I’m Hari, and I built CareerAgent. Thank you for signing up.',
      `I built it because my own job search was Naukri in one tab, LinkedIn in another and a few company pages in a third. Hours later I still did not know which jobs were worth my evening. So I made the tool I wished I had. ${a('/about', 'The longer story')}.`] },
    { h: '1. Add your resume', p: ['It takes a couple of minutes. After that every job gets a score and a short reason: the skills you match and the ones you are missing. Nothing is shared, and you can delete it all any time.'],
      raw: shot, button: ['Add your resume', link('/profile', c)] },
    { h: '2. Let it fill the forms', p: [`The Chrome extension fills an application form from your profile, then stops. You read it and press Submit yourself, every time. ${a('/extension', 'Get the extension')}.`], raw: demo },
    { h: '3. Get the writing done', p: ['Ask for a resume tailored to a job and a cover letter in your own words, or an answer to a screening question. Everything is a draft you edit before it is used.'], raw: drafts },
    { h: 'Also in there', p: [], list: [
      ['Jobs from the source', 'Straight from company career sites, with the date we last saw each one. Roles that close are removed.'],
      ['A tracker for the whole search', 'Save a job from LinkedIn, Naukri or any careers page and follow it through to an offer.'],
      ['Alerts', `New matches reach you as they appear, on Telegram. ${a('/pricing', 'See the plans')}.`],
    ] },
    { p: ['Searching and the tracker are free, with a few AI credits. Paid plans are one-time 30-day passes; nothing renews by itself.',
      'If something is confusing or missing, just reply. It comes straight to me and I read every one.', 'Thank you for giving it a try.', 'Hari'] },
  ], unsub);
}

export function passContent(name: string | null, pass: PassInfo, unsub: string): Content {
  const first = firstName(name);
  return render(`Your ${planName(pass.plan)} pass is active`, `Runs until ${day(pass.ends)}.`,
    [{ p: [`${first ? `Hi ${esc(first)}. ` : ''}Your CareerAgent ${planName(pass.plan)} pass is active.`] }, ...passBlocks(pass, 'pass')], unsub);
}

export function expiryContent(name: string | null, pass: PassInfo, unsub: string): Content {
  const first = firstName(name);
  const c = 'pass_expiring';
  return render(`Your ${planName(pass.plan)} pass ends on ${day(pass.ends)}`, 'Nothing renews by itself.', [
    { p: [`${first ? `Hi ${esc(first)}. ` : ''}Your CareerAgent ${planName(pass.plan)} pass ends on ${day(pass.ends)}, and nothing renews by itself. After that your account goes back to Free: search, the tracker and a few AI credits stay.`],
      button: ['Use it while it lasts', link('/jobs', c)] },
    { p: [`If you want to keep going, a new pass takes a minute from <a href="${link('/pricing', c)}" style="color:#2563eb">the pricing page</a>.`] },
  ], unsub);
}

export interface Match { id: string; title: string; company: string; score: number; logo?: boolean }
const logoIcon = (m: Match) => m.logo
  ? `<img src="${config.publicApiUrl}/v1/logos/${encodeURIComponent(m.company)}" width="32" height="32" alt="" bgcolor="#ffffff" style="display:block;width:32px;height:32px;border-radius:6px;border:1px solid #e5e7eb;background:#ffffff;object-fit:contain">`
  : `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="32" height="32" align="center" style="width:32px;height:32px;border-radius:6px;background:#e5e7eb;color:#374151;font-size:14px;font-weight:700">${esc((m.company.trim()[0] ?? '•').toUpperCase())}</td></tr></table>`;
export function winbackContent(stage: 1 | 2, matches: Match[], unsub: string, kind: 'match' | 'interest' = 'match'): Content {
  const c = `winback_${stage}`;
  const list = matches.map((m) => [`${m.score} · ${m.title}`, `${esc(m.company)} · <a href="${link(`/jobs/${m.id}`, c)}" style="color:#2563eb">View and apply</a>`, logoIcon(m)] as [string, string, string]);
  if (matches.length) {
    return render(
      stage === 1 ? `${matches.length === 1 ? 'A job match is' : `${matches.length} job matches are`} waiting on CareerAgent` : 'Still open: your best CareerAgent matches',
      'Scored against your profile.',
      [
        { p: [kind === 'interest' ? 'Here are the newest jobs like the ones you were looking at:' : stage === 1 ? 'Since you last visited, these are the best fits for your profile:' : 'These matches are still open:'], list },
        { p: [], button: [kind === 'interest' ? 'See more jobs' : 'See all your matches', link('/jobs', c)] },
      ], unsub);
  }
  return render(
    stage === 1 ? 'Pick up your job search where you left off' : 'New jobs are posted every day on CareerAgent',
    'Add your resume and every job gets a score.',
    [
      { p: ['Jobs from company career sites are added every day. Add your resume and each one gets a score and a reason, so you can pick the few worth your evening.'],
        button: ['Add your resume', link('/profile', c)] },
      { p: ['If something was missing or confusing, reply to this email. It comes to me and I read every one.'] },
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
      sender: { name: 'careeragent.fyi', email: config.mailFrom }, replyTo: { email: config.emailReplyTo },
      to: [{ email: to }], subject: c.subject, htmlContent: c.html, textContent: c.text, tags: [tag],
      headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw Object.assign(new Error(`Brevo responded ${res.status}`), { status: res.status });
  return ((await res.json()) as { messageId?: string }).messageId ?? 'unknown';
}

async function deliver(u: { id: string; email: string }, campaign: string, c: Content, unsub: string): Promise<boolean> {
  const id = await brevo(u.email, c, unsub, campaign);
  if (id === null) return false;
  await pool.query('INSERT INTO email_log (user_id, campaign, provider_id) VALUES ($1, $2, $3)', [u.id, campaign, id]);
  return true;
}

const NAME = `COALESCE(NULLIF(trim(u.name), ''), NULLIF(trim(p.profile->>'firstName'), ''), NULLIF(trim(p.profile->>'fullName'), ''))`;
const PASS = (plan: string): PassInfo['plan'] => (plan === 'plus' ? 'plus' : 'pro'); // the legacy 'basic' plan has Pro's features
export const OK_USER = `u.deleted_at IS NULL AND u.email_verified AND u.email_opt_out_at IS NULL AND u.email NOT LIKE '%@invalid'`;
const sent = (user: string, campaign: string, since = `'-infinity'`) =>
  `EXISTS (SELECT 1 FROM email_log l WHERE l.user_id = ${user} AND l.campaign = '${campaign}' AND l.sent_at >= ${since})`;

/**
 * Every minute (POST /v1/cron/welcome): the welcome (a minute after sign-up, never for accounts older than 2 hours), the "pass active" mail for a pass that started in the
 * last 6 hours (its own email, never merged into the welcome), and the "pass ends soon" reminder. Each is logged in email_log, which is also what stops a repeat.
 */
export async function runLifecycle(log: { warn: (o: object, m: string) => void }) {
  const out = { welcome: 0, pass: 0, expiry: 0, failed: 0 };
  if (!config.brevoApiKey) return out;
  const s = await getEmailSettings();
  const passOf = (r: any): PassInfo | undefined => (r.sub_plan ? { plan: PASS(r.sub_plan), ends: new Date(r.sub_end), paid: r.sub_provider !== 'admin', credits: r.sub_credits } : undefined);
  const go = async (what: keyof typeof out, fn: () => Promise<void>) => { try { await fn(); out[what]++; } catch (err) { out.failed++; log.warn({ err }, 'Lifecycle email failed'); } };
  // The user's longest live pass, with when it started.
  const SUB = `LEFT JOIN LATERAL (SELECT plan AS sub_plan, current_period_end AS sub_end, provider AS sub_provider, current_period_start AS sub_start, credits AS sub_credits FROM subscriptions
      WHERE user_id = u.id AND status = 'active' AND current_period_end > now() AND plan IN ('plus','pro','basic') ORDER BY current_period_end DESC LIMIT 1) sb ON true`;
  const BASE = `FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id ${SUB}`;
  const row = (r: any) => ({ id: r.id as string, email: r.email as string });

  if (s.welcome_enabled) {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, ${NAME} AS name, sb.sub_plan, sb.sub_end, sb.sub_provider ${BASE}
       WHERE ${OK_USER} AND u.created_at > now() - interval '2 hours' AND NOT ${sent('u.id', 'welcome')}
         AND u.created_at < now() - interval '1 minute' ORDER BY u.created_at LIMIT 50`);
    for (const r of rows) await go('welcome', async () => {
      const unsub = unsubUrl(r.id);
      await deliver(row(r), 'welcome', welcomeContent(r.name, unsub), unsub);
    });
  }
  if (s.pass_enabled) {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, ${NAME} AS name, sb.sub_plan, sb.sub_end, sb.sub_provider ${BASE}
       WHERE ${OK_USER} AND sb.sub_plan IS NOT NULL AND sb.sub_start > now() - interval '6 hours'
         AND NOT ${sent('u.id', 'pass', 'sb.sub_start')} ORDER BY sb.sub_start LIMIT 50`);
    for (const r of rows) await go('pass', async () => {
      const unsub = unsubUrl(r.id);
      await deliver(row(r), 'pass', passContent(r.name, passOf(r)!, unsub), unsub);
    });
  }
  if (s.expiry_enabled) {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, ${NAME} AS name, sb.sub_plan, sb.sub_end, sb.sub_provider ${BASE}
       WHERE ${OK_USER} AND sb.sub_plan IS NOT NULL AND sb.sub_end < now() + $1::int * interval '1 day'
         AND sb.sub_end - sb.sub_start > ($1::int + 1) * interval '1 day'
         AND NOT ${sent('u.id', 'pass_expiring', 'sb.sub_start')} ORDER BY sb.sub_end LIMIT 50`, [s.expiry_days]);
    for (const r of rows) await go('expiry', async () => {
      const unsub = unsubUrl(r.id);
      await deliver(row(r), 'pass_expiring', expiryContent(r.name, passOf(r)!, unsub), unsub);
    });
  }
  return out;
}
export const runLifecycleLocked = (log: FastifyBaseLogger) => withRunLock(LIFECYCLE_LOCK, () => recordCron('welcome', () => runLifecycle(log)));

/** The admin's "send me a test": real content, sample matches, sent to the admin's own address and not logged. */
export async function sendTest(to: string, kind: string): Promise<boolean> {
  const unsub = `${config.publicApiUrl}/v1/email/unsubscribe`;
  const sample: Match[] = [
    { id: '00000000-0000-0000-0000-000000000000', title: 'Senior Backend Engineer', company: 'Example Co', score: 88, logo: false },
    { id: '00000000-0000-0000-0000-000000000001', title: 'Product Engineer', company: 'Sample Labs', score: 81 },
  ];
  const pass: PassInfo = { plan: 'pro', ends: new Date(Date.now() + 30 * 864e5), paid: false };
  const c = kind === 'welcome' ? welcomeContent('Test', unsub)
    : kind === 'pass' ? passContent('Test', pass, unsub)
    : kind === 'expiry' ? expiryContent('Test', { ...pass, ends: new Date(Date.now() + 3 * 864e5) }, unsub)
    : kind === 'winback_2' ? winbackContent(2, sample, unsub)
    : kind === 'winback_plain' ? winbackContent(1, [], unsub)
    : winbackContent(1, sample, unsub);
  return (await brevo(to, { ...c, subject: `[test] ${c.subject}` }, unsub, 'test')) !== null;
}

// ---------------------------------------------------------------- admin broadcast as email

/** An admin broadcast (Admin > Notifications "Also send as email") as mail: the title is the subject, the body the text, the link the button. */
export interface BroadcastMail { id?: string; title: string; body: string; link: string | null }
/** A path becomes an absolute careeragent.fyi URL; our own links carry utm_source=email&utm_campaign=broadcast like every other mail, an external https link is left as written. */
const broadcastHref = (l: string) => {
  const u = new URL(l, `${config.webAppUrl}/`);
  return u.host === new URL(config.webAppUrl).host ? link(`${u.pathname}${u.search}${u.hash}`, 'broadcast') : u.toString();
};
export function broadcastContent(n: BroadcastMail, unsub: string): Content {
  const paras = n.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => esc(p).replace(/\n/g, '<br>'));
  return render(n.title, n.body.replace(/\s+/g, ' ').slice(0, 110), [{ h: n.title, p: paras, ...(n.link ? { button: ['Open', broadcastHref(n.link)] as [string, string] } : {}) }], unsub);
}
/** The owner's dry run: the real broadcast email to their own address, "[test]" in the subject, no email_log row. */
export async function sendBroadcastTest(to: string, n: BroadcastMail): Promise<boolean> {
  const unsub = `${config.publicApiUrl}/v1/email/unsubscribe`;
  const c = broadcastContent(n, unsub);
  return (await brevo(to, { ...c, subject: `[test] ${c.subject}` }, unsub, 'test')) !== null;
}

/** Everyone a broadcast reached in-app (user_notifications) who may also be mailed: the same audience, minus opt-outs, deleted and unverified. */
const MAILABLE = `FROM user_notifications un JOIN users u ON u.id = un.user_id WHERE un.notification_id = $1 AND ${OK_USER}`;
const NOT_MAILED = `NOT EXISTS (SELECT 1 FROM email_log l WHERE l.notification_id = un.notification_id AND l.user_id = un.user_id)`;
/** Per broadcast: how many are mailable now and how many of those are still waiting for their mail. */
export async function broadcastMailPending(ids: string[]): Promise<Map<string, number>> {
  const { rows } = await pool.query(
    `SELECT un.notification_id AS id, count(*)::int AS n FROM user_notifications un JOIN users u ON u.id = un.user_id
     WHERE un.notification_id = ANY($1::uuid[]) AND ${OK_USER} AND ${NOT_MAILED} GROUP BY 1`, [ids]);
  return new Map(rows.map((r) => [r.id as string, r.n as number]));
}
/** How many users a broadcast to this audience would also be mailed (the compose form's "N recipients after opt-outs"). */
export async function countMailable(activeDays: number | null): Promise<{ users: number; mailable: number }> {
  const { rows } = await pool.query(
    `SELECT count(*) FILTER (WHERE u.deleted_at IS NULL)::int AS users, count(*) FILTER (WHERE ${OK_USER})::int AS mailable FROM users u
     WHERE u.deleted_at IS NULL AND ($1::int IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.last_seen_at > now() - make_interval(days => $1)))`, [activeDays]);
  return rows[0];
}

// ponytail: fixed ceilings, not settings. BROADCAST_DAILY is the settings' own daily_cap maximum; BREVO_DAILY is Brevo's free plan (300/day), shared with
// welcome / pass / win-back mail. Raise both together when the plan changes (or move them into app_settings 'email' if the owner wants to edit them).
const BROADCAST_DAILY = 250, BREVO_DAILY = 300, BROADCAST_BATCH = 40, BROADCAST_GAP_MS = 250, BROADCAST_DAYS = 14;
const BROADCAST_LOCK = 727282;

/**
 * Sends the queued broadcast mail, a batch per call (the minute cron POST /v1/cron/welcome, and once right after an admin sends). Room is the
 * broadcast ceiling over a rolling 24 h, and Brevo's ceiling counting every campaign; what does not fit stays pending and the next run takes it.
 * Idempotent per user: the claim INSERT hits uq_email_log_broadcast, so only one caller ever owns (broadcast, user); a failed send that may succeed
 * later (429, 5xx, network) releases the claim, a permanent one (other 4xx) keeps it as status 'failed' so it is not retried every minute.
 * A crash between claim and send leaves a 'sent' row with no provider id: that user is skipped, never mailed twice.
 */
export async function drainBroadcastMail(log: { warn: (o: object, m: string) => void }) {
  const out = { sent: 0, failed: 0, pending: 0 };
  if (!config.brevoApiKey) return out;
  const { rows: used } = await pool.query(
    `SELECT count(*) FILTER (WHERE starts_with(campaign, 'broadcast_'))::int AS b, count(*)::int AS total FROM email_log WHERE sent_at > now() - interval '24 hours'`);
  let room = Math.max(0, Math.min(BROADCAST_DAILY - used[0].b, BREVO_DAILY - used[0].total));
  // ponytail: only broadcasts from the last BROADCAST_DAYS days are mailed, so a queue stuck behind the cap never goes out weeks late.
  const { rows: bs } = await pool.query(
    `SELECT id, title, body, link FROM notifications WHERE broadcast AND email AND created_at > now() - make_interval(days => $1) ORDER BY created_at`, [BROADCAST_DAYS]);
  let streak = 0;
  for (const n of bs as (BroadcastMail & { id: string })[]) {
    if (room > 0 && streak < 5) { // one batch per broadcast per run; the minute cron comes back for the rest
      const { rows } = await pool.query(
        `SELECT u.id, u.email ${MAILABLE} AND ${NOT_MAILED} ORDER BY u.id LIMIT $2`, [n.id, Math.min(room, BROADCAST_BATCH)]);
      for (const u of rows as { id: string; email: string }[]) {
        const claim = await pool.query(
          `INSERT INTO email_log (user_id, campaign, notification_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`, [u.id, `broadcast_${n.id}`, n.id]);
        if (!claim.rowCount) continue; // another run owns this one
        room--;
        try {
          const unsub = unsubUrl(u.id);
          const mid = await brevo(u.email, broadcastContent(n, unsub), unsub, 'broadcast');
          if (mid === null) throw new Error('BREVO_API_KEY is not set');
          await pool.query('UPDATE email_log SET provider_id = $2 WHERE id = $1', [claim.rows[0].id, mid]);
          out.sent++; streak = 0;
        } catch (err) {
          const st = (err as { status?: number }).status;
          if (st && st >= 400 && st < 500 && st !== 429) await pool.query(`UPDATE email_log SET status = 'failed' WHERE id = $1`, [claim.rows[0].id]);
          else { await pool.query('DELETE FROM email_log WHERE id = $1', [claim.rows[0].id]); room++; }
          out.failed++; streak++;
          log.warn({ err, userId: u.id, broadcast: n.id }, 'Broadcast email failed');
          if (streak >= 5) break; // Brevo is refusing everything: stop, the next minute tries again
        }
        await sleep(BROADCAST_GAP_MS);
      }
    }
  }
  out.pending = [...(await broadcastMailPending(bs.map((b) => b.id))).values()].reduce((a, b) => a + b, 0);
  return out;
}
export const runBroadcastMailLocked = (log: FastifyBaseLogger) => withRunLock(BROADCAST_LOCK, () => recordCron('broadcast_mail', () => drainBroadcastMail(log)));
let lastBroadcastRun: Promise<unknown> = Promise.resolve();
/** After an admin sends: start a run in the background (the HTTP response does not wait for it; the cron finishes whatever is left). */
export function kickBroadcastMail(log: FastifyBaseLogger) {
  lastBroadcastRun = runBroadcastMailLocked(log).catch((err) => log.warn({ err }, 'Broadcast email run failed'));
}
export const broadcastMailIdle = () => lastBroadcastRun;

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

const LIMIT = 5;
export async function topMatches(userId: string): Promise<{ matches: Match[]; kind: 'match' | 'interest' }> {
  const { rows } = await pool.query(
    `SELECT j.id, left(j.title, 90) AS title, j.company, s.score
     FROM user_job_scores s JOIN jobs j ON j.id = s.job_id
     WHERE s.user_id = $1 AND s.source = 'match' AND s.score >= 70 AND j.status = 'active' AND j.is_flagged = false
     ORDER BY s.score DESC, s.scored_at DESC LIMIT ${LIMIT}`, [userId]);
  // Mail clients show png/jpeg/gif only: anything else (ico, svg, webp, no logo) gets the letter tile.
  if (rows.length) return { matches: await withLogos(rows), kind: 'match' };
  // No resume or no scores yet: the newest jobs for what they searched (a saved search) or looked at.
  const { rows: terms } = await pool.query(
    `SELECT q FROM (
       SELECT params->>'q' AS q, created_at AS at FROM saved_searches WHERE user_id = $1 AND coalesce(params->>'q', '') <> ''
       UNION ALL SELECT j.title, e.at FROM product_events e JOIN jobs j ON j.id = (e.props->>'job_id')::uuid WHERE e.user_id = $1 AND e.name = 'job_view' AND e.props->>'job_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ) t ORDER BY at DESC LIMIT 3`, [userId]);
  const words = [...new Set(terms.flatMap((t) => String(t.q).toLowerCase().match(/[a-z][a-z+#.]{1,}/g) ?? []).filter((w) => !LEVEL.has(w)))].slice(0, 8);
  if (!words.length) return { matches: [], kind: 'match' };
  const { rows: jobs } = await pool.query(
    `SELECT j.id, left(j.title, 90) AS title, j.company, 0 AS score FROM jobs j
     WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND j.search_tsv @@ websearch_to_tsquery('english', $2)
       AND NOT EXISTS (SELECT 1 FROM product_events e WHERE e.user_id = $1 AND e.name = 'job_view' AND e.props->>'job_id' = j.id::text)
     ORDER BY j.first_seen_at DESC LIMIT ${LIMIT}`, [userId, words.join(' or ')]);
  return { matches: await withLogos(jobs), kind: 'interest' };
}
const LEVEL = new Set(['senior', 'junior', 'sr', 'jr', 'lead', 'staff', 'principal', 'associate', 'intern', 'remote', 'the', 'and', 'for', 'with', 'of']);
async function withLogos(rows: Match[]): Promise<Match[]> {
  const keys = rows.map((m) => normalizeCompanyKey(String(m.company)));
  const ok = new Set((await pool.query(
    `SELECT company_key FROM company_logos WHERE company_key = ANY($1) AND NOT not_found AND bytes IS NOT NULL AND content_type ~* '^image/(png|jpeg|gif)'`, [keys])).rows.map((r) => r.company_key));
  return rows.map((m, i) => ({ ...m, logo: ok.has(keys[i]) }));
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
      const t = await topMatches(u.id);
      if (await deliver(u, `winback_${u.stage}`, winbackContent(u.stage, t.matches, unsub, t.kind), unsub)) sent++;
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

const ASSETS: Record<string, string> = { 'logo.png': 'image/png', 'jobs.png': 'image/png', 'autofill.gif': 'image/gif', 'drafts.png': 'image/png', 'google-sans.woff2': 'font/woff2' };
const OUT = new Set(['hard_bounce', 'spam', 'complaint', 'blocked', 'invalid_email', 'unsubscribed']);

export async function mailRoutes(app: FastifyInstance) {
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    raw.post('/v1/cron/welcome', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await runLifecycleLocked(request.log);
      if (!result) return reply.code(409).send({ error: 'A lifecycle run is already in progress.', code: 'conflict' });
      kickBroadcastMail(request.log); // the broadcast mail queue, in the background: a skipped run (lock held) is retried next minute
      return result;
    });

    raw.get('/v1/email/assets/:file', async (request, reply) => {
      const f = String((request.params as any).file);
      const type = ASSETS[f];
      if (!type) return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin').header('Cache-Control', 'public, max-age=86400');
      return reply.type(type).send(await readFile(path.join(process.cwd(), 'email-assets', f)));
    });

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
      if (!secretEquals((request.query as any)?.key, await webhookSecret())) return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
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
