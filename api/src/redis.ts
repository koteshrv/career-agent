import Redis from 'ioredis';
import { config } from './config';

// Fail fast instead of queueing: with the defaults a Redis outage makes every
// command wait through 20 reconnect attempts, which would hang each request
// that checks a rate limit. Callers treat a rejected command as "allow".
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
});

// Fixed-window counter: adds `amount` and returns the new total for the
// window. `bucket` namespaces the key so independent counters (the blanket
// per-IP limit, a tighter one for reports, a daily job budget) don't share
// one. INCRBY and EXPIRE run in one transaction: a counter left without a
// TTL would never reset.
export async function incrementCounter(
  key: string,
  windowSeconds: number,
  bucket: string = 'global',
  amount: number = 1
): Promise<number> {
  const redisKey = `ratelimit:${bucket}:${key}`;
  const results = await redis.multi().incrby(redisKey, amount).expire(redisKey, windowSeconds, 'NX').exec();
  return results?.[0]?.[1] as number;
}

export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  bucket: string = 'global',
  amount: number = 1
): Promise<boolean> {
  return (await incrementCounter(key, windowSeconds, bucket, amount)) <= limit;
}
