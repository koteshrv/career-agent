import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Razorpay over its REST API with plain fetch and basic auth (no SDK).
 * Env is read at call time; the lead moves these into config.ts:
 * RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET,
 * RAZORPAY_PLAN_PRO_INR_<MONTH|QUARTER>.
 */
export const env = (name: string): string => process.env[name] || '';

/** Swapped for a fake in tests. */
export const http: { fetch: typeof fetch } = { fetch: (...args) => globalThis.fetch(...args) };

export class UpstreamError extends Error {}

export interface RazorpaySubscription {
  id: string;
  status: string;
  plan_id?: string;
  current_start: number | null;
  current_end: number | null;
}

export async function razorpay<T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const auth = Buffer.from(`${env('RAZORPAY_KEY_ID')}:${env('RAZORPAY_KEY_SECRET')}`).toString('base64');
  let res: Response;
  try {
    res = await http.fetch(`https://api.razorpay.com/v1${path}`, {
      method,
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new UpstreamError(`Razorpay ${method} ${path} failed: ${(err as Error).message}`);
  }
  if (!res.ok) throw new UpstreamError(`Razorpay ${method} ${path} returned ${res.status}`);
  return (await res.json()) as T;
}

function hmacMatches(secret: string, payload: string | Buffer, signature: unknown): boolean {
  if (!secret || typeof signature !== 'string') return false;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Checkout.js handler signature for a subscription payment. */
export const verifyPaymentSignature = (paymentId: string, subscriptionId: string, signature: unknown) =>
  hmacMatches(env('RAZORPAY_KEY_SECRET'), `${paymentId}|${subscriptionId}`, signature);

/** Checkout.js handler signature for a one-time order payment (note the order: order id first). */
export const verifyOrderSignature = (orderId: string, paymentId: string, signature: unknown) =>
  hmacMatches(env('RAZORPAY_KEY_SECRET'), `${orderId}|${paymentId}`, signature);

/** X-Razorpay-Signature over the raw request body. */
export const verifyWebhookSignature = (rawBody: Buffer, signature: unknown) =>
  hmacMatches(env('RAZORPAY_WEBHOOK_SECRET'), rawBody, signature);

