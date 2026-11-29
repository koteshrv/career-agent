import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config';

/**
 * The draft token POST /v1/ai/tailor hands out: lets this user chat on this draft for this job (POST /v1/ai/resume-chat)
 * for 14 days, CHAT_TURNS turns (counted in Redis under `rchat:<r>`). Stateless: an HMAC-SHA256 over a base64url payload
 * `{ u: userId, j: jobKey, r: random id, exp: unix seconds }`; nothing about the resume or the chat is stored.
 */
export const CHAT_TURNS = 50;
const TTL_S = 14 * 86_400;

const key = () => createHmac('sha256', config.jwtSecret).update('resume-chat').digest();
const sign = (payload: string) => createHmac('sha256', key()).update(payload).digest('base64url');

/** What a draft is bound to: the CareerAgent job id (`jobId`, already checked to be one), else a hash of the posting text. */
export const draftJobKey = (jobId: string | undefined, description: string | undefined) =>
  jobId ? jobId.trim().toLowerCase() : createHash('sha256').update((description ?? '').trim().slice(0, 8000)).digest('hex');

export function signDraftToken(userId: string, jobKey: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, j: jobKey, r: randomBytes(12).toString('base64url'), exp: Math.floor(now / 1000) + TTL_S })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** The token's turn id and expiry, or null when it is forged, for another user or job, or expired. */
export function verifyDraftToken(token: string, userId: string, jobKey: string, now = Date.now()): { r: string; exp: number } | null {
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (p?.u !== userId || p?.j !== jobKey || typeof p?.r !== 'string' || typeof p?.exp !== 'number' || p.exp * 1000 <= now) return null;
    return { r: p.r, exp: p.exp };
  } catch {
    return null;
  }
}
