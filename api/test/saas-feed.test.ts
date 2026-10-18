import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { feedLimits } from '../src/saas/feed';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const defaults = { ...feedLimits };

async function user(plan: 'free' | 'pro' = 'free'): Promise<{ id: string; token: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [
    `f${randomBytes(6).toString('hex')}@example.com`,
  ]);
  const id = rows[0].id;
  const token = `cant_${randomBytes(24).toString('base64url')}`;
  await pool.query('INSERT INTO node_tokens (user_id, token_hash) VALUES ($1, $2)', [id, sha(token)]);
  const session = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(session), id]);
  if (plan === 'pro') {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', $2, 'pro', 'active', 'month', 'INR', 299, NOW() + INTERVAL '20 days')`,
      [id, `sub_${id}`]
    );
  }
  return { id, token, cookie: `ca_session=${session}` };
}

async function job(fields: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const url = `https://boards.greenhouse.io/feed/${id}`;
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(url), company: 'Feed Co', title: 'Engineer', url,
    raw_description: 'The whole posting.', ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}

const feed = (token: string | null, query = '', headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: `/v1/feed/jobs${query}`, headers: { ...(token ? { 'x-node-token': token } : {}), ...headers } });

/** Every page from `cursor` on, as [ids, last cursor]. */
async function drain(token: string, query = '', cursor: string | null = null): Promise<[any[], string | null]> {
  const out: any[] = [];
  for (let i = 0; i < 50; i++) {
    const res = await feed(token, `?${query}${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    out.push(...body.jobs);
    cursor = body.next_cursor;
    if (!body.has_more) return [out, cursor];
  }
  throw new Error('feed never ended');
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  Object.assign(feedLimits, defaults, { lagSeconds: 0 });
  await pool.query('TRUNCATE jobs CASCADE');
  const keys = await redis.keys('ratelimit:quota-feed:*');
  if (keys.length) await redis.del(...keys);
});

afterAll(() => {
  Object.assign(feedLimits, defaults);
});

describe('GET /v1/feed/jobs', () => {
  it('needs a node token, not a session or a guess', async () => {
    const u = await user();
    expect((await feed(null)).statusCode).toBe(401);
    expect((await feed(null, '', { cookie: u.cookie })).statusCode).toBe(401);
    expect((await feed(`${u.token}x`)).statusCode).toBe(401);
    expect((await feed('cant_nope')).json().code).toBe('unauthenticated');
    expect((await feed(u.token)).statusCode).toBe(200);
    await pool.query('UPDATE users SET deleted_at = now() WHERE id = $1', [u.id]);
    expect((await feed(u.token)).statusCode).toBe(401);
  });

  it('pages by cursor in update order without gaps or repeats, and serves the full posting', async () => {
    const u = await user();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await job({ title: `Engineer ${i}`, country_code: 'IN', structured_metadata: { skills: ['go'] } }));

    const first = (await feed(u.token, '?limit=2')).json();
    expect(first.jobs.map((j: any) => j.id)).toEqual(ids.slice(0, 2));
    expect(first.has_more).toBe(true);
    expect(first.jobs[0]).toMatchObject({
      company: 'Feed Co', title: 'Engineer 0', country_code: 'IN', status: 'active',
      raw_description: 'The whole posting.', structured_metadata: { skills: ['go'] },
    });
    expect(first.jobs[0].updated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);

    const [rest, cursor] = await drain(u.token, 'limit=2', first.next_cursor);
    expect(rest.map((j) => j.id)).toEqual(ids.slice(2));

    // Caught up: nothing new, and the cursor holds its place.
    const idle = (await feed(u.token, `?cursor=${cursor}`)).json();
    expect(idle).toEqual({ jobs: [], next_cursor: cursor, has_more: false });

    // An edit moves a job to the end of the stream; a re-verification does not.
    await pool.query('UPDATE jobs SET last_verified_at = now() + INTERVAL \'1 second\', verification_count = 5 WHERE id = $1', [ids[0]]);
    expect((await feed(u.token, `?cursor=${cursor}`)).json().jobs).toEqual([]);
    await pool.query("UPDATE jobs SET title = 'Senior Engineer' WHERE id = $1", [ids[1]]);
    const edited = (await feed(u.token, `?cursor=${cursor}`)).json();
    expect(edited.jobs.map((j: any) => [j.id, j.title])).toEqual([[ids[1], 'Senior Engineer']]);

    expect((await feed(u.token, '?cursor=garbage')).statusCode).toBe(400);
    expect((await feed(u.token, '?limit=9999')).statusCode).toBe(200);
  });

  it('holds back rows younger than the lag', async () => {
    const u = await user();
    await job();
    feedLimits.lagSeconds = 3600;
    expect((await feed(u.token)).json().jobs).toEqual([]);
  });

  it('sends closures and flags as id-only tombstones after a cursor, never on a first pull', async () => {
    const u = await user();
    // Closed before this copy ever saw it. (Had it sorted after the first pull's last row, it would come later as a
    // tombstone for an id the copy never had, which a client ignores.)
    await job({ status: 'expired' });
    const open = await job();
    const closing = await job();
    const flagged = await job();

    const [all, cursor] = await drain(u.token);
    expect(all.map((j) => j.id)).toEqual([open, closing, flagged]);

    await pool.query("UPDATE jobs SET status = 'expired' WHERE id = $1", [closing]);
    await pool.query('UPDATE jobs SET is_flagged = TRUE WHERE id = $1', [flagged]);
    const [changes] = await drain(u.token, '', cursor);
    expect(changes).toEqual([{ id: closing, status: 'closed' }, { id: flagged, status: 'closed' }]);
  });

  it('filters by country, remote region and since', async () => {
    const u = await user();
    const inOffice = await job({ country_code: 'IN', workplace_type: 'onsite' });
    const sg = await job({ country_code: 'SG', workplace_type: 'hybrid' });
    const us = await job({ country_code: 'US', workplace_type: 'onsite' });
    const remoteAny = await job({ workplace_type: 'remote' });
    const remoteApac = await job({ workplace_type: 'remote', structured_metadata: { remote_region: 'APAC' } });
    const remoteEu = await job({ workplace_type: 'remote', structured_metadata: { remote_region: 'EU' } });
    const remoteUs = await job({ workplace_type: 'remote', country_code: 'US' });

    const ids = async (query: string) => (await drain(u.token, query))[0].map((j) => j.id);
    expect(await ids('countries=IN,sg')).toEqual([inOffice, sg]);
    expect(await ids('remote=worldwide')).toEqual([remoteAny, remoteApac, remoteEu, remoteUs]);
    expect(await ids('remote=india')).toEqual([remoteAny]);
    expect(await ids('remote=apac')).toEqual([remoteAny, remoteApac]);
    expect(await ids('countries=IN&remote=india')).toEqual([inOffice, remoteAny]);
    expect(await ids('countries=US')).toEqual([us, remoteUs]);

    await pool.query("UPDATE jobs SET updated_at = now() - INTERVAL '10 days' WHERE id <> $1", [sg]);
    expect(await ids(`since=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}`)).toEqual([sg]);

    for (const query of ['?countries=IND', '?remote=mars', '?since=yesterday']) {
      expect((await feed(u.token, query)).statusCode).toBe(400);
    }
  });

  it('counts full rows against a daily feed quota of its own, then answers 429 with Retry-After', async () => {
    feedLimits.free = 3;
    const u = await user();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await job());

    const res = await feed(u.token);
    const body = res.json();
    expect(body.jobs.map((j: any) => j.id)).toEqual(ids.slice(0, 3)); // capped at what is left, never over
    expect(body.has_more).toBe(true);
    expect(res.headers['x-quota-limit']).toBe('3');
    expect(res.headers['x-quota-remaining']).toBe('0');

    const over = await feed(u.token, `?cursor=${body.next_cursor}`);
    expect(over.statusCode).toBe(429);
    expect(over.json().code).toBe('daily_quota');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect(over.headers['x-quota-remaining']).toBe('0');

    // Separate from the browse quota, and per account: a Pro account gets the paid allowance.
    expect(await redis.get(`ratelimit:quota-rows:user:${u.id}`)).toBeNull();
    const pro = await user('pro');
    const proRes = await feed(pro.token, '?limit=1');
    expect(proRes.headers['x-quota-limit']).toBe(String(feedLimits.paid));
    expect(proRes.headers['x-quota-remaining']).toBe(String(feedLimits.paid - 1));
  });

  it('does not charge tombstones', async () => {
    feedLimits.free = 2;
    const u = await user();
    const a = await job();
    const b = await job();
    const first = (await feed(u.token)).json();
    expect(first.jobs).toHaveLength(2);
    await redis.del(`ratelimit:quota-feed:user:${u.id}`);
    await pool.query("UPDATE jobs SET status = 'expired' WHERE id IN ($1, $2)", [a, b]);
    const res = await feed(u.token, `?cursor=${first.next_cursor}`);
    expect(res.json().jobs).toEqual([a, b].sort().map((id) => ({ id, status: 'closed' }))); // one statement: one updated_at, then id order
    expect(res.headers['x-quota-remaining']).toBe('2');
  });
});
