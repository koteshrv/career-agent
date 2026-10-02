import Redis from 'ioredis';
import { config } from './config';

// Fail fast instead of queueing: with the defaults a Redis outage makes every
// command wait through 20 reconnect attempts, which would hang each request
// that checks a rate limit. Callers treat a rejected command as "allow".
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
});

// Fixed-window counter. `bucket` namespaces the key so independent limits
// (the blanket per-IP limit, a tighter one for reports, a daily job budget)
// don't share a counter. `amount` lets one request consume more than one unit.
// INCRBY and EXPIRE run in one transaction: a counter left without a TTL
// would block that client permanently.
export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  bucket: string = 'global',
  amount: number = 1
): Promise<boolean> {
  const redisKey = `ratelimit:${bucket}:${key}`;
  const results = await redis.multi().incrby(redisKey, amount).expire(redisKey, windowSeconds, 'NX').exec();
  const current = results?.[0]?.[1] as number;
  return current <= limit;
}
