import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hashClientIp } from '../app';
import { config } from '../config';
import { pool } from '../db';
import { bonusLeft } from './credits';
import { SaasError, clientIp, requireUser } from './session';

/**
 * "Give 20, get 20": a friend who signs up through your link and passes the abuse checks gets REFERRAL_CREDITS (20)
 * bonus AI credits, and so do you, each expiring after REFERRAL_BONUS_DAYS (90) and spent after the monthly pool
 * (src/saas/credits.ts). At most REFERRAL_MONTHLY_CAP (10) rewarded referrals per referrer per UTC calendar month;
 * later ones are recorded as 'capped' and never rewarded. Env is read at call time.
 *
 * The web keeps ?ref=<code> in localStorage and, after the sign-in that created the account (email code, Google or
 * GitHub alike), posts it to /v1/referrals/claim: one route for every sign-in method, nothing threaded through OAuth.
 */
const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n >= 0 ? n : fallback;
};
export const referralCredits = () => envInt('REFERRAL_CREDITS', 20);
export const referralBonusDays = () => envInt('REFERRAL_BONUS_DAYS', 90);
export const referralCap = () => envInt('REFERRAL_MONTHLY_CAP', 10);

// Crockford base32: no i, l, o or u, so a code read aloud or retyped survives.
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const newCode = () => Array.from(crypto.randomBytes(8), (b) => ALPHABET[b & 31]).join('');
const CODE_RE = /^[0-9a-z]{7,8}$/;
// The cap's calendar month, in UTC.
const MONTH_START = `date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

/** The user's code, made on first use. Idempotent: a code, once set, never changes. */
export async function referralCode(userId: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { rows } = await pool.query(
        `UPDATE users SET referral_code = COALESCE(referral_code, $2) WHERE id = $1 RETURNING referral_code`,
        [userId, newCode()]
      );
      if (!rows[0]) throw new SaasError(401, 'unauthenticated', 'Please sign in.');
      return rows[0].referral_code;
    } catch (err: any) {
      if (err?.code !== '23505' || attempt >= 4) throw err; // 2^40 codes: a collision is rare, five in a row is a bug
    }
  }
}

/** Lowercase, +tag stripped, and for Gmail the dots too (and googlemail.com is gmail.com). */
export function normalizeEmail(email: string): string {
  const [local, domain] = email.trim().toLowerCase().split('@');
  const d = domain === 'googlemail.com' ? 'gmail.com' : domain;
  const l = local.split('+')[0];
  return `${d === 'gmail.com' ? l.replace(/\./g, '') : l}@${d}`;
}

export type ClaimOutcome = { status: 'rewarded' | 'capped' | 'rejected'; reason?: string; credits?: number };

/**
 * Records `refereeId` as referred by the owner of `code`, and rewards both when every check holds. Throws 404 for an
 * unknown code and 409 when the account already has a referral (a second claim is never recorded).
 */
export async function claimReferral(refereeId: string, rawCode: string, ipHash: string): Promise<ClaimOutcome> {
  const code = rawCode.trim().toLowerCase();
  if (!CODE_RE.test(code)) throw new SaasError(404, 'invalid_code', 'That invite link is not valid.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Locking the referrer serialises its claims, so two at once cannot both pass the cap.
    const referrer = (await client.query(
      'SELECT id, email FROM users WHERE referral_code = $1 AND deleted_at IS NULL FOR UPDATE', [code]
    )).rows[0];
    if (!referrer) throw new SaasError(404, 'invalid_code', 'That invite link is not valid.');
    const referee = (await client.query(
      `SELECT email, email_verified, created_at > NOW() - INTERVAL '24 hours' AS new,
         EXISTS (SELECT 1 FROM referrals WHERE referee_user_id = users.id) AS referred
       FROM users WHERE id = $1`, [refereeId]
    )).rows[0];
    if (!referee) throw new SaasError(401, 'unauthenticated', 'Please sign in.');
    if (referee.referred) throw new SaasError(409, 'already_claimed', 'This account has already used an invite.');

    const sameNetwork = (await client.query(
      `SELECT 1 FROM sessions WHERE user_id = $1 AND ip_hash = $2
       UNION ALL SELECT 1 FROM referrals WHERE referee_user_id = $1 AND ip_hash = $2 LIMIT 1`, [referrer.id, ipHash]
    )).rowCount! > 0;
    const reason =
      referrer.id === refereeId ? 'self_referral'
      : !referee.new ? 'account_not_new'
      : !referee.email_verified ? 'email_unverified'
      : normalizeEmail(referrer.email) === normalizeEmail(referee.email) ? 'self_referral'
      : sameNetwork ? 'same_network'
      : null;
    let outcome: ClaimOutcome;
    if (reason) {
      outcome = { status: 'rejected', reason };
    } else {
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS n FROM referrals
         WHERE referrer_user_id = $1 AND status = 'rewarded' AND rewarded_at >= ${MONTH_START}`,
        [referrer.id]
      );
      outcome = rows[0].n >= referralCap() ? { status: 'capped', reason: 'monthly_cap' } : { status: 'rewarded', credits: referralCredits() };
    }
    await client.query(
      `INSERT INTO referrals (referee_user_id, referrer_user_id, code, status, reason, ip_hash, rewarded_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $4 = 'rewarded' THEN NOW() END)`,
      [refereeId, referrer.id, code, outcome.status, outcome.reason ?? null, ipHash]
    );
    if (outcome.status === 'rewarded' && referralCredits() > 0) {
      await client.query(
        `INSERT INTO ai_bonus_credits (user_id, quarters, reason, expires_at)
         SELECT u, $2::int, r, NOW() + make_interval(days => $3::int)
         FROM (VALUES ($1::uuid, 'referred'), ($4::uuid, 'referral')) AS v(u, r)`,
        [refereeId, referralCredits() * 4, referralBonusDays(), referrer.id]
      );
    }
    await client.query('COMMIT');
    return outcome;
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    // Two claims of one account at once: the primary key lets one through.
    if (err?.code === '23505') throw new SaasError(409, 'already_claimed', 'This account has already used an invite.');
    throw err;
  } finally {
    client.release();
  }
}

export async function referralSummary(userId: string) {
  const code = await referralCode(userId);
  const [{ rows }, bonus] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'rewarded' AND rewarded_at >= ${MONTH_START})::int AS month,
         COUNT(*) FILTER (WHERE status = 'rewarded')::int AS total, COUNT(*) FILTER (WHERE status = 'capped')::int AS capped
       FROM referrals WHERE referrer_user_id = $1`,
      [userId]
    ),
    bonusLeft(userId),
  ]);
  const r = rows[0];
  return {
    code,
    url: `${config.webAppUrl}/?ref=${code}`,
    rewarded_this_month: r.month,
    cap: referralCap(),
    total_rewarded: r.total,
    /** Friends who joined while you were over the monthly cap: recorded, not rewarded. */
    pending: r.capped,
    credits_per_referral: referralCredits(),
    bonus_credits_left: bonus.q / 4,
    bonus_expires_at: bonus.expiresAt,
  };
}

const ipHashOf = (request: FastifyRequest) => hashClientIp(clientIp(request));

export async function referralRoutes(app: FastifyInstance) {
  app.get('/v1/referrals', async (request, reply) => {
    const user = await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return referralSummary(user.id);
  });

  app.post('/v1/referrals/claim', async (request) => {
    const user = await requireUser(request);
    const code = (request.body as any)?.code;
    if (typeof code !== 'string') throw new SaasError(400, 'invalid_input', 'Send the invite code as `code`.');
    return claimReferral(user.id, code, ipHashOf(request));
  });
}
