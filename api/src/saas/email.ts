import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';

/** "a***@example.com": enough to tell addresses apart in logs, not to read them. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

async function viaResend(payload: object): Promise<void> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.resendApiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(config.emailReplyTo ? { reply_to: config.emailReplyTo, ...payload } : payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend responded ${res.status}`);
}

/**
 * Sends a sign-in code. EMAIL_PROVIDER=log only records that a code went out
 * (and, outside production, the code itself so local sign-in works);
 * EMAIL_PROVIDER=resend posts to Resend's HTTPS API. Throws on a failed send.
 */
export async function sendSignInCode(email: string, code: string, log: FastifyBaseLogger): Promise<void> {
  if (config.emailProvider === 'resend') {
    return viaResend({
      from: config.emailFrom,
      to: [email],
      subject: `${code} is your CareerAgent sign-in code`,
      text: `Your CareerAgent sign-in code is ${code}.\n\nIt expires in 10 minutes. If you did not ask for it, ignore this email.`,
    });
  }
  log.info({ to: maskEmail(email), ...(config.isProduction ? {} : { code }) }, 'Sign-in code sent');
}

/** Any other email, through the same provider switch. Throws on a failed send. */
export async function sendEmail(
  m: { from: string; to: string; subject: string; text: string; headers?: Record<string, string> },
  log: FastifyBaseLogger
): Promise<void> {
  if (config.emailProvider === 'resend') return viaResend({ ...m, to: [m.to] });
  log.info({ to: maskEmail(m.to), subject: m.subject }, 'Email sent');
}
