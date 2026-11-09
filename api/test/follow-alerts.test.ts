import crypto, { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';

const ORIGIN = 'http://localhost:5173';
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let telegramSent: any[] = [];

async function signIn(plan: 'free' | 'plus' | 'pro' = 'free'): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [`u${randomBytes(6).toString('hex')}@example.com`]);
  const id = rows[0].id;
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), id]);
  if (plan !== 'free') {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', $2, $3, 'active', 'month', 'INR', $4, NOW() + INTERVAL '20 days')`,
      [id, `sub_${id}`, plan, plan === 'plus' ? 149 : 249]
    );
  }
  return { id, cookie: `ca_session=${token}` };
}

async function seedJob(fields: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`), company: 'Acme', title: 'Software Engineer',
    url: `https://boards.greenhouse.io/seed/${id}`, ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}

const json = (method: string, url: string, cookie: string | null, payload?: object) =>
  app.inject({
    method: method as any, url, payload: payload === undefined ? undefined : JSON.stringify(payload),
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}) },
  });
const get = (url: string, cookie: string | null) => app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const tick = () => app.inject({ method: 'POST', url: '/v1/cron/alerts', headers: CRON });
const linkTelegram = (userId: string, chat = 4242) => pool.query('INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, $2)', [userId, chat]);
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length) await redis.del(...counters);
  process.env.TELEGRAM_ALERTS_BOT_TOKEN = '123:bot-token';
  process.env.TELEGRAM_ALERTS_BOT_USERNAME = '@CareerAgentAlertsBot';
  delete process.env.TELEGRAM_ALERTS_PER_HOUR;
  delete process.env.TELEGRAM_ALERTS_PER_DAY;
  telegramSent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      telegramSent.push(JSON.parse(init.body));
      return Response.json({ ok: true }, { status: 200 });
    }
    return new Response('{}', { status: 500 });
  });
});

afterEach(() => {
  delete process.env.TELEGRAM_ALERTS_BOT_TOKEN;
  delete process.env.TELEGRAM_ALERTS_BOT_USERNAME;
  delete process.env.TELEGRAM_ALERTS_PER_HOUR;
});

describe('follows: lists for every plan', () => {
  it('need a session', async () => {
    expect((await get('/v1/follows', null)).statusCode).toBe(401);
    expect((await json('POST', '/v1/follows', null, { company: 'Acme' })).statusCode).toBe(401);
    expect((await get('/v1/search-alerts', null)).statusCode).toBe(401);
  });

  it('a free user can follow, but push is reported as not enabled', async () => {
    const u = await signIn('free');
    const res = await json('POST', '/v1/follows', u.cookie, { company: '  Acme Corp ' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ company: 'Acme Corp', push: true, push_enabled: false, push_reason: 'upgrade_required', new_count: 0 });
    const list = (await get('/v1/follows', u.cookie)).json();
    expect(list.max).toBe(10);
    expect(list.follows).toHaveLength(1);
    expect(list.follows[0].push_reason).toBe('upgrade_required');
  });

  it('Pro without Telegram says telegram_not_linked; linked Pro is enabled; push:false is off without a reason', async () => {
    const u = await signIn('pro');
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    expect(f).toMatchObject({ push_enabled: false, push_reason: 'telegram_not_linked' });
    await linkTelegram(u.id);
    expect((await get('/v1/follows', u.cookie)).json().follows[0]).toMatchObject({ push_enabled: true, push_reason: null });
    const off = await json('POST', '/v1/follows', u.cookie, { company: 'ACME', push: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ id: f.id, push: false, push_enabled: false, push_reason: null });
  });

  it('following again is idempotent; the 11th company is 409 limit_reached, and re-following at the cap still works', async () => {
    const u = await signIn('free');
    for (let i = 1; i <= 10; i++) expect((await json('POST', '/v1/follows', u.cookie, { company: `Co ${i}` })).statusCode).toBe(201);
    const over = await json('POST', '/v1/follows', u.cookie, { company: 'Co 11' });
    expect(over.statusCode).toBe(409);
    expect(over.json().code).toBe('limit_reached');
    expect((await json('POST', '/v1/follows', u.cookie, { company: 'co 3' })).statusCode).toBe(200);
    expect((await get('/v1/follows', u.cookie)).json().follows).toHaveLength(10);
  });

  it('rejects an empty company', async () => {
    const u = await signIn();
    expect((await json('POST', '/v1/follows', u.cookie, { company: '' })).statusCode).toBe(400);
    expect((await json('POST', '/v1/follows', u.cookie, { company: '   ' })).statusCode).toBe(400);
  });

  it('delete is scoped to the owner', async () => {
    const a = await signIn();
    const b = await signIn();
    const f = (await json('POST', '/v1/follows', a.cookie, { company: 'Acme' })).json();
    expect((await json('DELETE', `/v1/follows/${f.id}`, b.cookie)).statusCode).toBe(404);
    expect((await json('POST', `/v1/follows/${f.id}/seen`, b.cookie)).statusCode).toBe(404);
    expect((await json('DELETE', '/v1/follows/not-a-uuid', a.cookie)).statusCode).toBe(404);
    expect((await json('DELETE', `/v1/follows/${f.id}`, a.cookie)).statusCode).toBe(204);
    expect((await get('/v1/follows', a.cookie)).json().follows).toHaveLength(0);
  });

  it('new_count counts jobs created since last_seen_at, per company, and /seen resets it', async () => {
    const u = await signIn();
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    await pool.query('UPDATE followed_companies SET last_seen_at = $2 WHERE id = $1', [f.id, hoursAgo(1)]);
    await seedJob({ company: 'Acme', created_at: hoursAgo(5) }); // before last_seen_at
    await seedJob({ company: 'ACME ', title: 'A' }); // same company by key
    await seedJob({ company: 'Acme', title: 'B' });
    await seedJob({ company: 'Other', title: 'C' });
    await seedJob({ company: 'Acme', title: 'D', status: 'expired' });
    await seedJob({ company: 'Acme', title: 'E', is_flagged: true });
    expect((await get('/v1/follows', u.cookie)).json().follows[0]).toMatchObject({ new_count: 2, new_count_capped: false });
    expect((await json('POST', `/v1/follows/${f.id}/seen`, u.cookie)).statusCode).toBe(204);
    expect((await get('/v1/follows', u.cookie)).json().follows[0].new_count).toBe(0);
  });

  it('new_count is capped at 99', async () => {
    const u = await signIn();
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    await pool.query('UPDATE followed_companies SET last_seen_at = $2 WHERE id = $1', [f.id, hoursAgo(1)]);
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url)
       SELECT gen_random_uuid(), 'fp-cap-' || g, 'Acme', 'T' || g, 'https://boards.greenhouse.io/cap/' || g FROM generate_series(1, 105) g`
    );
    expect((await get('/v1/follows', u.cookie)).json().follows[0]).toMatchObject({ new_count: 99, new_count_capped: true });
  });
});

describe('search alerts: lists for every plan', () => {
  it('create / list / patch / delete, with the cap of 5', async () => {
    const u = await signIn('free');
    const made = await json('POST', '/v1/search-alerts', u.cookie, { name: 'Rust', params: { q: 'rust', workplace_type: 'remote' } });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ name: 'Rust', push: true, push_enabled: false, push_reason: 'upgrade_required', new_count: 0 });
    for (let i = 2; i <= 5; i++) expect((await json('POST', '/v1/search-alerts', u.cookie, { params: { q: `kw${i}` } })).statusCode).toBe(201);
    const over = await json('POST', '/v1/search-alerts', u.cookie, { params: { q: 'six' } });
    expect(over.statusCode).toBe(409);
    expect(over.json().code).toBe('limit_reached');
    expect((await get('/v1/search-alerts', u.cookie)).json()).toMatchObject({ max: 5, alerts: expect.any(Array) });

    const id = made.json().id;
    const patched = await json('PATCH', `/v1/search-alerts/${id}`, u.cookie, { name: null, push: false });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ name: null, push: false, push_enabled: false, push_reason: null, params: { q: 'rust', workplace_type: 'remote' } });
    expect((await json('PATCH', `/v1/search-alerts/${id}`, u.cookie, {})).statusCode).toBe(400);
    expect((await json('DELETE', `/v1/search-alerts/${id}`, u.cookie)).statusCode).toBe(204);
    expect((await json('DELETE', `/v1/search-alerts/${id}`, u.cookie)).statusCode).toBe(404);
  });

  it('rejects params that are unknown, malformed or that match every job', async () => {
    const u = await signIn();
    expect((await json('POST', '/v1/search-alerts', u.cookie, { params: { nope: 'x' } })).statusCode).toBe(400);
    expect((await json('POST', '/v1/search-alerts', u.cookie, { params: {} })).statusCode).toBe(400);
    expect((await json('POST', '/v1/search-alerts', u.cookie, { params: { sort: 'recent' } })).statusCode).toBe(400);
    expect((await json('POST', '/v1/search-alerts', u.cookie, { params: { yoe_min: 99 } })).statusCode).toBe(400);
  });

  it("another user's alert is 404; new params restart the clocks", async () => {
    const a = await signIn();
    const b = await signIn();
    const made = (await json('POST', '/v1/search-alerts', a.cookie, { params: { q: 'rust' } })).json();
    expect((await json('PATCH', `/v1/search-alerts/${made.id}`, b.cookie, { push: false })).statusCode).toBe(404);
    expect((await json('POST', `/v1/search-alerts/${made.id}/seen`, b.cookie)).statusCode).toBe(404);
    await pool.query('UPDATE search_alerts SET last_seen_at = $2, last_checked_at = $2 WHERE id = $1', [made.id, hoursAgo(10)]);
    await json('PATCH', `/v1/search-alerts/${made.id}`, a.cookie, { params: { q: 'go' } });
    const { rows } = await pool.query('SELECT last_seen_at > now() - interval \'1 minute\' AS seen, last_checked_at > now() - interval \'1 minute\' AS checked FROM search_alerts WHERE id = $1', [made.id]);
    expect(rows[0]).toEqual({ seen: true, checked: true });
  });

  it('new_count follows the search filters', async () => {
    const u = await signIn();
    const made = (await json('POST', '/v1/search-alerts', u.cookie, { params: { q: 'rust', workplace_type: 'remote' } })).json();
    await pool.query('UPDATE search_alerts SET last_seen_at = $2 WHERE id = $1', [made.id, hoursAgo(1)]);
    await seedJob({ title: 'Rust Engineer', workplace_type: 'remote' });
    await seedJob({ title: 'Senior Rust Developer', workplace_type: 'remote' });
    await seedJob({ title: 'Rust Engineer', workplace_type: 'onsite' });
    await seedJob({ title: 'Java Engineer', workplace_type: 'remote' });
    expect((await get('/v1/search-alerts', u.cookie)).json().alerts[0].new_count).toBe(2);
  });
});

describe('push tick (POST /v1/cron/alerts)', () => {
  it('sends a followed company\'s new jobs to a Pro user in batches of 10, once, and moves the watermark', async () => {
    const u = await signIn('pro');
    await linkTelegram(u.id);
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    await pool.query('UPDATE followed_companies SET last_checked_at = $2 WHERE id = $1', [f.id, hoursAgo(1)]);
    for (let i = 0; i < 12; i++) await seedJob({ company: 'Acme', title: `Role ${i}` });
    await seedJob({ company: 'Other', title: 'Not followed' });

    const res = await tick();
    expect(res.statusCode).toBe(200);
    expect(res.json().follow).toMatchObject({ users: 1, groups: 1, jobs: 12 });
    expect(telegramSent).toHaveLength(2);
    expect(telegramSent.every((m) => String(m.chat_id) === '4242')).toBe(true);
    expect(telegramSent[0].text).toContain('<b>10 new jobs at Acme</b>');
    expect(telegramSent[1].text).toContain('<b>2 new jobs at Acme</b>');
    expect(telegramSent.map((m) => m.text).join('\n')).not.toContain('Not followed');
    expect((await pool.query('SELECT count(*)::int AS n FROM telegram_alerts WHERE user_id = $1', [u.id])).rows[0].n).toBe(12);
    const { rows } = await pool.query('SELECT last_checked_at > now() - interval \'1 minute\' AS moved FROM followed_companies WHERE id = $1', [f.id]);
    expect(rows[0].moved).toBe(true);

    telegramSent = [];
    await tick();
    expect(telegramSent).toHaveLength(0); // watermark moved and telegram_alerts dedupes the overlap window
  });

  it('does not push for free or plus users, or for push:false, and leaves their watermark alone', async () => {
    const free = await signIn('free');
    const plus = await signIn('plus');
    const pro = await signIn('pro');
    for (const [i, [u, push]] of ([[free, true], [plus, true], [pro, false]] as const).entries()) {
      await linkTelegram(u.id, 1001 + i);
      await json('POST', '/v1/follows', u.cookie, { company: 'Acme', push });
    }
    await pool.query('UPDATE followed_companies SET last_checked_at = $1', [hoursAgo(1)]);
    await seedJob({ company: 'Acme' });
    const res = await tick();
    expect(res.json().follow).toMatchObject({ users: 0, jobs: 0 });
    expect(telegramSent).toHaveLength(0);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM followed_companies WHERE last_checked_at < now() - interval \'30 minutes\'');
    expect(rows[0].n).toBe(3);
  });

  it('skips jobs already alerted to the user (match alerts share telegram_alerts)', async () => {
    const u = await signIn('pro');
    await linkTelegram(u.id);
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    await pool.query('UPDATE followed_companies SET last_checked_at = $2 WHERE id = $1', [f.id, hoursAgo(1)]);
    const seen = await seedJob({ company: 'Acme', title: 'Already alerted' });
    await seedJob({ company: 'Acme', title: 'Brand new' });
    await pool.query('INSERT INTO telegram_alerts (user_id, job_id) VALUES ($1, $2)', [u.id, seen]);
    await tick();
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0].text).toContain('Brand new');
    expect(telegramSent[0].text).not.toContain('Already alerted');
  });

  it('a job matching a followed company and a search alert goes out once, under the first group', async () => {
    const u = await signIn('pro');
    await linkTelegram(u.id);
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    const s = (await json('POST', '/v1/search-alerts', u.cookie, { name: 'Rust', params: { q: 'rust' } })).json();
    await pool.query('UPDATE followed_companies SET last_checked_at = $2 WHERE id = $1', [f.id, hoursAgo(1)]);
    await pool.query('UPDATE search_alerts SET last_checked_at = $2 WHERE id = $1', [s.id, hoursAgo(1)]);
    await seedJob({ company: 'Acme', title: 'Rust Engineer' });
    await seedJob({ company: 'Globex', title: 'Rust Developer' });
    await tick();
    const texts = telegramSent.map((m) => m.text as string);
    expect(texts.filter((t) => t.includes('Rust Engineer'))).toHaveLength(1);
    expect(texts.filter((t) => t.includes('Rust Developer'))).toHaveLength(1);
    expect(texts.some((t) => t.includes('at Acme'))).toBe(true);
    expect(texts.some((t) => t.includes('for “Rust”'))).toBe(true);
  });

  it('shares the hourly message cap, and a group cut short keeps its watermark so the rest goes next time', async () => {
    process.env.TELEGRAM_ALERTS_PER_HOUR = '1';
    const u = await signIn('pro');
    await linkTelegram(u.id);
    const f = (await json('POST', '/v1/follows', u.cookie, { company: 'Acme' })).json();
    const old = hoursAgo(1);
    await pool.query('UPDATE followed_companies SET last_checked_at = $2 WHERE id = $1', [f.id, old]);
    for (let i = 0; i < 12; i++) await seedJob({ company: 'Acme', title: `Role ${i}` });
    await tick();
    expect(telegramSent).toHaveLength(1); // 10 of 12, then the cap
    expect((await pool.query('SELECT count(*)::int AS n FROM telegram_alerts WHERE user_id = $1', [u.id])).rows[0].n).toBe(10);
    const { rows } = await pool.query('SELECT last_checked_at = $2 AS unchanged FROM followed_companies WHERE id = $1', [f.id, old]);
    expect(rows[0].unchanged).toBe(true);

    // The cap lifts: only the 2 left over are sent.
    const counters = await redis.keys('ratelimit:*');
    if (counters.length) await redis.del(...counters);
    telegramSent = [];
    await tick();
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0].text).toContain('<b>2 new jobs at Acme</b>');
  });

  it('pushes a saved-search alert\'s new jobs only, grouped under its name', async () => {
    const u = await signIn('pro');
    await linkTelegram(u.id);
    const s = (await json('POST', '/v1/search-alerts', u.cookie, { name: 'Remote Rust', params: { q: 'rust', workplace_type: 'remote' } })).json();
    await pool.query('UPDATE search_alerts SET last_checked_at = $2 WHERE id = $1', [s.id, hoursAgo(1)]);
    await seedJob({ title: 'Rust Engineer', workplace_type: 'remote' });
    await seedJob({ title: 'Rust Engineer Onsite', workplace_type: 'onsite' });
    await seedJob({ title: 'Java Engineer', workplace_type: 'remote' });
    await seedJob({ title: 'Old Rust Engineer', workplace_type: 'remote', created_at: hoursAgo(30) });
    const res = await tick();
    expect(res.json().follow).toMatchObject({ users: 1, groups: 1, jobs: 1 });
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0].text).toContain('<b>1 new job for “Remote Rust”</b>');
    expect(telegramSent[0].text).toContain('Rust Engineer');
    expect(telegramSent[0].text).not.toContain('Onsite');
    expect(telegramSent[0].text).not.toContain('Old Rust');
  });

  it('does nothing without Telegram linked or when the bot blocked us', async () => {
    const noLink = await signIn('pro');
    const blocked = await signIn('pro');
    await pool.query('INSERT INTO telegram_links (user_id, chat_id, blocked_at) VALUES ($1, 77, now())', [blocked.id]);
    for (const u of [noLink, blocked]) await json('POST', '/v1/follows', u.cookie, { company: 'Acme' });
    await pool.query('UPDATE followed_companies SET last_checked_at = $1', [hoursAgo(1)]);
    await seedJob({ company: 'Acme' });
    const res = await tick();
    expect(res.json().follow).toMatchObject({ users: 0, jobs: 0 });
    expect(telegramSent).toHaveLength(0);
  });

  it('the cron route keeps its existing fields', async () => {
    const body = (await tick()).json();
    expect(body).toMatchObject({ users: 0, alerted: 0, jobs: 0, follow: { users: 0, groups: 0, jobs: 0 } });
  });
});
