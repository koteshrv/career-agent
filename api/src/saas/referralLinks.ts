import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config';
import { hashClientIp, isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { audit, grantAdminPass, requireAdmin } from './admin';
import { clientIp, requireUser, SaasError } from './session';

/**
 * Owner-made referral links (migration 0041) and every user's friend link (0042). The owner puts
 * `${WEB_APP_URL}/r/<code>` in a post; the web page calls GET /v1/ref/:code (counts a click) and, signed in,
 * POST /v1/ref/:code/redeem, which grants a pass through the same code as the admin grant (grantAdminPass); a friend link (kind 'user') grants AI credits instead.
 * Admin side: /v1/admin/referrals*. One referral pass per user ever (referral_redemptions.user_id is unique).
 */
const CLICK_DEDUPE_MIN = 30;
const BOT_UA = /bot|crawl|spider|preview|facebookexternalhit|slack|discord|telegram|whatsapp|curl|wget|python|node-fetch|headless/i;
const uaClass = (ua: unknown) => (typeof ua !== 'string' || BOT_UA.test(ua) ? 'bot' : /mobile|android|iphone/i.test(ua) ? 'mobile' : 'desktop');
const newCode = () => crypto.randomBytes(7).toString('base64url'); // 10 chars, 56 bits
const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n >= 0 ? n : fallback;
};
const inviteeCredits = () => envInt('REFERRAL_INVITEE_CREDITS', 20);
const inviterCredits = () => envInt('REFERRAL_INVITER_CREDITS', 20);
const inviterCapCredits = () => envInt('REFERRAL_INVITER_CAP_CREDITS', 50);
const bonusDays = () => envInt('REFERRAL_BONUS_DAYS', 60); // friend credits expire like the old invite credits did

/** Lowercase, +tag stripped, and for Gmail the dots too (and googlemail.com is gmail.com). */
function normalizeEmail(email: string): string {
  const [local, domain] = email.trim().toLowerCase().split('@');
  const d = domain === 'googlemail.com' ? 'gmail.com' : domain;
  const l = local.split('+')[0];
  return `${d === 'gmail.com' ? l.replace(/\./g, '') : l}@${d}`;
}

/** Bonus AI credits (spent after the monthly pool, spendable on Free), the same ai_bonus_credits rows the old invite used. */
const grantCredits = (q: Q2, userId: string, credits: number, reason: string) =>
  q.query(`INSERT INTO ai_bonus_credits (user_id, quarters, reason, expires_at) VALUES ($1, $2::int, $3, now() + make_interval(days => $4::int))`,
    [userId, credits * 4, reason, bonusDays()]);
type Q2 = { query: (sql: string, params?: unknown[]) => Promise<unknown> };
// ponytail: a short list of the common throwaway domains; swap for a maintained list if abuse shows up.
const DISPOSABLE = new Set(['mailinator.com', 'guerrillamail.com', 'sharklasers.com', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'yopmail.com',
  'trashmail.com', 'getnada.com', 'throwawaymail.com', 'dispostable.com', 'maildrop.cc', 'fakeinbox.com', 'mailnesia.com', 'mintemail.com']);
const CODE_RE = /^[A-Za-z0-9_-]{6,32}$/;

async function limited(request: FastifyRequest, bucket: string, max: number) {
  const ok = await checkRateLimit(hashClientIp(clientIp(request)), max, 60, bucket).catch(() => true); // fails open, like the rest
  if (!ok) throw new SaasError(429, 'rate_limited', 'Too many requests. Please try again in a minute.', 60);
}

const LINK_COLS = 'id, code, note, plan, days, max_redemptions, expires_at, active, created_by, created_at';
const urlOf = (code: string) => `${config.webAppUrl}/invite/${code}`;
const linkId = (request: FastifyRequest) => {
  const id = (request.params as { id: string }).id;
  if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'Not found.');
  return id;
};

/** The user's own invite link code, made on first use (one per user, the code never changes). */
async function ensureUserLink(userId: string): Promise<string> {
  await pool.query(
    `INSERT INTO referral_links (code, note, plan, days, kind, owner_user_id, created_by)
     VALUES ($1, 'user invite', 'pro', 0, 'user', $2, 'user') ON CONFLICT (owner_user_id) WHERE owner_user_id IS NOT NULL DO NOTHING`,
    [newCode(), userId]
  );
  return (await pool.query('SELECT code FROM referral_links WHERE owner_user_id = $1', [userId])).rows[0].code;
}

/** An old `?ref=` invite code (users.referral_code, the retired give-20-get-20 system) maps to its owner's new link; anything else is returned as is. */
async function resolveCode(code: string): Promise<string> {
  if (!/^[0-9a-z]{7,8}$/.test(code)) return code;
  if ((await pool.query('SELECT 1 FROM referral_links WHERE code = $1', [code])).rowCount) return code;
  const u = (await pool.query('SELECT id FROM users WHERE referral_code = $1 AND deleted_at IS NULL', [code])).rows[0];
  return u ? ensureUserLink(u.id) : code;
}

export async function referralLinkRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ public
  app.get('/v1/ref/:code', async (request, reply) => {
    await limited(request, 'ref', 60);
    reply.header('Cache-Control', 'no-store');
    const raw = (request.params as { code: string }).code;
    if (!CODE_RE.test(raw)) return { valid: false };
    const code = await resolveCode(raw);
    const { rows } = await pool.query(
      `SELECT id, plan, days, kind FROM referral_links WHERE code = $1 AND active AND (expires_at IS NULL OR expires_at > now())`, [code]
    );
    const l = rows[0];
    if (!l) return { valid: false };
    const cls = uaClass(request.headers['user-agent']);
    if (cls !== 'bot') {
      // The same visitor (ip hash) inside 30 minutes counts once.
      await pool.query(
        `INSERT INTO referral_clicks (link_id, ip_hash, ua_class)
         SELECT $1, $2, $3 WHERE NOT EXISTS (
           SELECT 1 FROM referral_clicks WHERE link_id = $1 AND ip_hash = $2 AND at > now() - make_interval(mins => $4::int))`,
        [l.id, hashClientIp(clientIp(request)), cls, CLICK_DEDUPE_MIN]
      );
    }
    return l.kind === 'user' ? { valid: true, credits: inviteeCredits(), by_friend: true } : { valid: true, days: l.days, plan: l.plan };
  });

  app.post('/v1/ref/:code/redeem', async (request) => {
    const user = await requireUser(request);
    await limited(request, 'ref-redeem', 30);
    const code = CODE_RE.test((request.params as { code: string }).code) ? await resolveCode((request.params as { code: string }).code) : '';
    const ipHash = hashClientIp(clientIp(request));
    const client = await pool.connect();
    let reward: { owner: string; status: string; credits: number } | null = null;
    try {
      await client.query('BEGIN');
      const { rows } = CODE_RE.test(code)
        ? await client.query(`SELECT id, plan, days, max_redemptions, expires_at, active, kind, owner_user_id FROM referral_links WHERE code = $1 FOR UPDATE`, [code])
        : { rows: [] };
      const l = rows[0];
      if (!l) throw new SaasError(404, 'not_found', 'This invite link is not valid.');
      if (!l.active || (l.expires_at && new Date(l.expires_at) <= new Date())) throw new SaasError(409, 'conflict', 'This invite link has expired.');
      if (l.owner_user_id === user.id) throw new SaasError(409, 'conflict', 'You cannot use your own invite link. Share it with a friend.');
      const friend = l.kind === 'user';
      const [done, paid, used] = await Promise.all([
        client.query('SELECT 1 FROM referral_redemptions WHERE user_id = $1', [user.id]),
        client.query(`SELECT 1 FROM subscriptions WHERE user_id = $1 AND provider <> 'admin' AND status <> 'created' LIMIT 1`, [user.id]),
        client.query('SELECT COUNT(*)::int AS n FROM referral_redemptions WHERE link_id = $1', [l.id]),
      ]);
      if (done.rowCount) throw new SaasError(409, 'conflict', 'You have already used an invite link. Each account can use one.');
      if (paid.rowCount && !friend) throw new SaasError(409, 'conflict', 'This invite is for new members. Your account already has a paid plan.');
      if (l.max_redemptions != null && used.rows[0].n >= l.max_redemptions) throw new SaasError(409, 'conflict', 'This invite link has reached its limit.');
      let granted = { subscriptionId: null as string | null }, rewardStatus: string | null = null, rewardCredits = 0;
      if (!friend) {
        if (l.days < 1) throw new SaasError(409, 'conflict', 'This invite link is not giving access right now.');
        granted = await grantAdminPass(client, user.id, l.days);
      } else {
        // Friend link: both sides get AI credits. The invitee's are not conditional; the inviter's are withheld (and the reason
        // recorded) for the same network, a throwaway address, a lookalike of their own address, a deleted inviter or once they
        // have earned the cap. The locked link row serialises these checks.
        if (inviteeCredits() > 0) await grantCredits(client, user.id, inviteeCredits(), 'referred');
        const inviter = (await client.query('SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL', [l.owner_user_id])).rows[0];
        const me = (await client.query('SELECT email FROM users WHERE id = $1', [user.id])).rows[0];
        const sameNet = (await client.query(
          `SELECT 1 FROM sessions WHERE user_id = $1 AND ip_hash = $2 AND created_at > now() - interval '30 days' LIMIT 1`, [l.owner_user_id, ipHash]
        )).rowCount! > 0;
        const earned = (await client.query(`SELECT COALESCE(SUM(reward_credits), 0)::int AS n FROM referral_redemptions WHERE link_id = $1`, [l.id])).rows[0].n;
        const room = Math.min(inviterCredits(), inviterCapCredits() - earned);
        rewardStatus =
          !inviter ? 'inviter_gone'
          : normalizeEmail(inviter.email) === normalizeEmail(me.email) ? 'self'
          : DISPOSABLE.has(String(me.email).split('@')[1]?.toLowerCase()) ? 'disposable_email'
          : sameNet ? 'same_network'
          : room <= 0 ? 'capped'
          : 'granted';
        if (rewardStatus === 'granted') {
          rewardCredits = room; // a last, partial reward tops the inviter up to the cap exactly
          await grantCredits(client, l.owner_user_id, rewardCredits, 'referral');
        }
        reward = { owner: l.owner_user_id, status: rewardStatus, credits: rewardCredits };
      }
      await client.query(
        'INSERT INTO referral_redemptions (link_id, user_id, subscription_id, reward_status, reward_credits) VALUES ($1, $2, $3, $4, $5)',
        [l.id, user.id, granted.subscriptionId, rewardStatus, rewardCredits]
      );
      await client.query('COMMIT');
      if (reward) {
        await audit({ email: 'system' }, 'referral_reward', reward.owner, { status: reward.status, credits: reward.credits, invitee: user.id, invitee_credits: inviteeCredits() }).catch(() => {});
      }
      return friend ? { ok: true, credits: inviteeCredits(), by_friend: true } : { ok: true, days: l.days, plan: l.plan };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // The signed-in user's own invite link, made on first use, with their counts.
  app.get('/v1/referrals/mine', async (request, reply) => {
    const user = await requireUser(request);
    const code = await ensureUserLink(user.id);
    const { rows } = await pool.query(
      `SELECT (SELECT COUNT(DISTINCT c.ip_hash)::int FROM referral_clicks c WHERE c.link_id = l.id) AS invited,
         (SELECT COUNT(*)::int FROM referral_redemptions r WHERE r.link_id = l.id) AS joined,
         (SELECT COALESCE(SUM(r.reward_credits), 0)::int FROM referral_redemptions r WHERE r.link_id = l.id) AS credits_earned
       FROM referral_links l WHERE l.owner_user_id = $1`, [user.id]
    );
    reply.header('Cache-Control', 'no-store');
    return { code, url: urlOf(code), ...rows[0], invitee_credits: inviteeCredits(), inviter_credits: inviterCredits(), cap_credits: inviterCapCredits() };
  });

  // ------------------------------------------------------------------ admin
  app.get('/v1/admin/referrals', async (request, reply) => {
    await requireAdmin(request);
    const cols = `l.id, l.code, l.note, l.plan, l.days, l.max_redemptions, l.expires_at, l.active, l.created_by, l.created_at, l.kind,
         (SELECT COUNT(*)::int FROM referral_clicks c WHERE c.link_id = l.id) AS clicks,
         (SELECT COUNT(DISTINCT c.ip_hash)::int FROM referral_clicks c WHERE c.link_id = l.id) AS unique_clicks,
         (SELECT MAX(c.at) FROM referral_clicks c WHERE c.link_id = l.id) AS last_click_at,
         (SELECT COUNT(*)::int FROM referral_redemptions r WHERE r.link_id = l.id) AS redemptions,
         (SELECT COUNT(*)::int FROM referral_redemptions r WHERE r.link_id = l.id AND ${PAID_AFTER}) AS conversions`;
    const [links, users, totals] = await Promise.all([
      pool.query(`SELECT ${cols} FROM referral_links l WHERE l.kind = 'admin' ORDER BY l.created_at DESC LIMIT 500`),
      pool.query(
        `SELECT ${cols}, u.email AS owner_email,
           (SELECT COALESCE(SUM(r.reward_credits), 0)::int FROM referral_redemptions r WHERE r.link_id = l.id) AS credits_earned
         FROM referral_links l LEFT JOIN users u ON u.id = l.owner_user_id WHERE l.kind = 'user'
         ORDER BY redemptions DESC, clicks DESC LIMIT 50`
      ),
      pool.query(
        `SELECT (SELECT COUNT(*)::int FROM referral_links WHERE kind = 'user') AS links,
           (SELECT COUNT(*)::int FROM referral_clicks c JOIN referral_links l ON l.id = c.link_id WHERE l.kind = 'user') AS clicks,
           COUNT(*)::int AS redemptions,
           COUNT(*) FILTER (WHERE r.reward_status = 'granted')::int AS rewarded,
           COALESCE(SUM(r.reward_credits), 0)::int AS credits_rewarded,
           COUNT(*) FILTER (WHERE r.reward_status IS NOT NULL AND r.reward_status <> 'granted')::int AS rejected
         FROM referral_redemptions r JOIN referral_links l ON l.id = r.link_id AND l.kind = 'user'`
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return {
      items: links.rows.map((r) => ({ ...r, url: urlOf(r.code) })),
      user_links: users.rows.map((r) => ({ ...r, url: urlOf(r.code) })),
      user_totals: totals.rows[0],
    };
  });

  app.post('/v1/admin/referrals', {
    schema: {
      body: {
        type: 'object', required: ['note', 'days'],
        properties: {
          note: { type: 'string', maxLength: 300 }, plan: { type: 'string', enum: ['basic', 'pro'] }, // always Pro; 'basic' from admin web builds before 0067
          days: { type: 'integer', minimum: 1, maximum: 3650 }, max_redemptions: { type: ['integer', 'null'], minimum: 1, maximum: 1_000_000 },
          expires_at: { type: ['string', 'null'], maxLength: 40 },
        },
      },
    },
  }, async (request, reply) => {
    const admin = await requireAdmin(request);
    const b = request.body as { note: string; plan?: string; days: number; max_redemptions?: number | null; expires_at?: string | null };
    const note = sanitizeText(b.note).trim();
    if (!note) throw new SaasError(400, 'invalid_input', 'A note is required, so you can tell the links apart.');
    const expires = b.expires_at ? new Date(b.expires_at) : null;
    if (expires && Number.isNaN(expires.getTime())) throw new SaasError(400, 'invalid_input', '`expires_at` must be a date.');
    const { rows } = await pool.query(
      `INSERT INTO referral_links (code, note, plan, days, max_redemptions, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${LINK_COLS}`,
      [newCode(), note, 'pro', b.days, b.max_redemptions ?? null, expires, admin.email]
    );
    await audit(admin, 'create_referral', rows[0].id, { code: rows[0].code, note, days: b.days, plan: rows[0].plan });
    return reply.status(201).send({ code: rows[0].code, url: urlOf(rows[0].code), link: rows[0] });
  });

  app.patch('/v1/admin/referrals/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          note: { type: 'string', maxLength: 300 }, active: { type: 'boolean' },
          max_redemptions: { type: ['integer', 'null'], minimum: 1, maximum: 1_000_000 }, expires_at: { type: ['string', 'null'], maxLength: 40 },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const id = linkId(request);
    const b = request.body as { note?: string; active?: boolean; max_redemptions?: number | null; expires_at?: string | null };
    const sets: string[] = [];
    const params: unknown[] = [id];
    const set = (col: string, v: unknown) => sets.push(`${col} = $${params.push(v)}`);
    if (b.note !== undefined) {
      const note = sanitizeText(b.note).trim();
      if (!note) throw new SaasError(400, 'invalid_input', 'The note cannot be empty.');
      set('note', note);
    }
    if (b.active !== undefined) set('active', b.active);
    if (b.max_redemptions !== undefined) set('max_redemptions', b.max_redemptions);
    if (b.expires_at !== undefined) {
      const d = b.expires_at ? new Date(b.expires_at) : null;
      if (d && Number.isNaN(d.getTime())) throw new SaasError(400, 'invalid_input', '`expires_at` must be a date.');
      set('expires_at', d);
    }
    if (!sets.length) throw new SaasError(400, 'invalid_input', 'Nothing to change.');
    const { rows } = await pool.query(`UPDATE referral_links SET ${sets.join(', ')} WHERE id = $1 RETURNING ${LINK_COLS}`, params);
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such link.');
    await audit(admin, 'update_referral', id, b as Record<string, unknown>);
    return { link: { ...rows[0], url: urlOf(rows[0].code) } };
  });

  app.delete('/v1/admin/referrals/:id', async (request) => {
    const admin = await requireAdmin(request);
    const id = linkId(request);
    const { rows } = await pool.query(`DELETE FROM referral_links WHERE id = $1 AND kind = 'admin' RETURNING code, note`, [id]); // clicks and redemption rows cascade; granted passes stay
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such link.');
    await audit(admin, 'delete_referral', id, { code: rows[0].code, note: rows[0].note });
    return { ok: true };
  });

  app.get('/v1/admin/referrals/:id', async (request, reply) => {
    await requireAdmin(request);
    const id = linkId(request);
    const { rows } = await pool.query(`SELECT ${LINK_COLS} FROM referral_links WHERE id = $1`, [id]);
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such link.');
    const [daily, redeemers] = await Promise.all([
      pool.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
           (SELECT COUNT(*)::int FROM referral_clicks c WHERE c.link_id = $1 AND c.at::date = d) AS clicks,
           (SELECT COUNT(*)::int FROM referral_redemptions r WHERE r.link_id = $1 AND r.redeemed_at::date = d) AS redemptions
         FROM generate_series(current_date - 29, current_date, '1 day') d ORDER BY d`, [id]
      ),
      pool.query(
        `SELECT u.email, r.redeemed_at, (${PAID_AFTER}) AS paid
         FROM referral_redemptions r JOIN users u ON u.id = r.user_id WHERE r.link_id = $1 ORDER BY r.redeemed_at DESC LIMIT 500`, [id]
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { link: { ...rows[0], url: urlOf(rows[0].code) }, daily: daily.rows, redeemers: redeemers.rows };
  });
}

// A redeemer who later paid: a provider-paid subscription or a paid invoice dated after the redemption.
const PAID_AFTER = `(EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = r.user_id AND s.provider <> 'admin' AND s.status <> 'created' AND s.created_at > r.redeemed_at)
  OR EXISTS (SELECT 1 FROM invoices i WHERE i.user_id = r.user_id AND i.provider <> 'admin' AND i.status = 'paid' AND i.issued_at > r.redeemed_at))`;
