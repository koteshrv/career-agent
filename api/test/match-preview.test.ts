import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { resetEmbedKeys } from '../src/saas/embed';
import { extractSkills } from '../src/saas/matchPreview';

/** POST /v1/match/preview: anonymous resume text in, nearest jobs out, nothing stored. Embeddings are stubbed at the Gemini fetch. */
const { rows: ext } = await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`);
const HAS_VECTOR = ext.length > 0;
const ORIGIN = 'http://localhost:5173';
const TOPICS = ['rust', 'python', 'sales', 'design', 'kotlin'];
const vec = (text: string) => {
  const v = Array(768).fill(0);
  TOPICS.forEach((w, i) => { if (text.toLowerCase().includes(w)) v[i] = 1; });
  v[767] = 0.01;
  return v;
};
const RESUME = 'Senior backend engineer. Eight years of Python, Django, PostgreSQL and AWS. Built Kafka pipelines and Kubernetes deployments. '.repeat(3);
let jwt = '';
let ipN = 0;
const preview = (body: unknown, opts: { ip?: string; auth?: boolean; country?: string } = {}) =>
  app.inject({
    method: 'POST', url: '/v1/match/preview', payload: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      'content-type': 'application/json', origin: ORIGIN,
      ...(opts.auth === false ? {} : { authorization: `Bearer ${jwt}` }),
      'x-trusted-client-ip': opts.ip ?? `198.51.100.${(ipN++ % 200) + 1}`,
      ...(opts.country ? { 'cf-ipcountry': opts.country } : {}),
    },
  });
let seq = 0;
async function seedJob(fields: Record<string, unknown> = {}, embedText?: string): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`),
    company: `Co ${seq++}`, title: 'Software Engineer', url: `https://boards.greenhouse.io/seed/${id}`, country_code: 'IN', ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  if (embedText && HAS_VECTOR) {
    await pool.query(`INSERT INTO job_embeddings (job_id, model, dims, embedding, input_hash) VALUES ($1, 'm', 768, $2::vector, 'h')`, [id, `[${vec(embedText).join(',')}]`]);
  }
  return id;
}
/** Row counts of every table a stored resume could land in. */
const counts = async () => {
  const c: Record<string, number> = {};
  const { rows } = await pool.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`);
  for (const { tablename } of rows) c[tablename] = (await pool.query(`SELECT count(*)::int AS n FROM "${tablename}"`)).rows[0].n;
  return c;
};
const dataKeys = async () => (await redis.keys('*')).filter((k) => !k.startsWith('ratelimit:')).sort();

beforeAll(async () => {
  await app.ready();
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
  jwt = (app as any).jwt.sign({ human: true }, { expiresIn: '1h' });
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs, ai_requests CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.unlink(...counters);
  resetEmbedKeys();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url: any, init: any) => {
    const texts = JSON.parse(init.body).requests.map((r: any) => r.content.parts[0].text);
    return Response.json({ embeddings: texts.map((t: string) => ({ values: vec(t) })) });
  });
});

describe('POST /v1/match/preview', () => {
  it('finds the skills in the text, most mentioned first', () => {
    expect(extractSkills('I write Python. Python, Django, Go and Google Cloud; C++ too. Not "rustic".')).toEqual(['python', 'django', 'google cloud', 'c++']);
  });

  it('needs the bot-check token, valid input and a readable resume', async () => {
    expect((await preview({ text: RESUME }, { auth: false })).statusCode).toBe(401);
    expect((await preview({})).statusCode).toBe(400);
    expect((await preview({ text: 5 })).statusCode).toBe(400);
    const empty = await preview({ text: '   ok  ' });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toMatch(/could not read/);
    expect((await preview('not json')).statusCode).toBe(400);
  });

  it('refuses a body past the size limit', async () => {
    const res = await preview({ text: 'a'.repeat(200 * 1024) });
    expect(res.statusCode).toBe(413);
  });

  it.skipIf(!HAS_VECTOR)('returns the nearest jobs with a match label and skills, India first, and stores nothing', async () => {
    const py = await seedJob({ title: 'Python Developer', structured_metadata: { tech_stack: ['Python', 'Django', 'PostgreSQL'] } }, 'python');
    const rs = await seedJob({ title: 'Rust Engineer', structured_metadata: { tech_stack: ['Rust'] } }, 'rust');
    const us = await seedJob({ title: 'Python Engineer', country_code: 'US', structured_metadata: { tech_stack: ['Python'] } }, 'python');
    await seedJob({ title: 'Closed Python', status: 'expired' }, 'python');
    await seedJob({ title: 'Flagged Python', is_flagged: true }, 'python');
    const before = await counts();
    const keysBefore = await dataKeys();

    const res = await preview({ text: RESUME });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body.mode).toBe('vector');
    expect(body.skills).toEqual(expect.arrayContaining(['Python', 'Django', 'PostgreSQL', 'AWS']));
    expect(body.skills.length).toBeLessThanOrEqual(8);
    const ids = body.matches.map((m: any) => m.id);
    expect(ids[0]).toBe(py);
    expect(ids).toContain(rs);
    expect(ids).toContain(us); // the world follows when India alone has fewer than 20
    expect(ids.indexOf(py)).toBeLessThan(ids.indexOf(us));
    expect(body.matches).toHaveLength(3);
    expect(body.matches[0]).toMatchObject({ id: py, title: 'Python Developer', match_label: expect.stringMatching(/^(strong|good|fair|low)$/) });
    expect(Object.keys(body.matches[0]).sort()).toEqual(['company', 'country_code', 'id', 'location', 'match', 'match_label', 'posted_at', 'skills_have', 'title', 'url', 'workplace_type']);
    expect(body.matches[0].skills_have).toEqual(expect.arrayContaining(['python']));

    expect(await counts()).toEqual(before);
    expect(await dataKeys()).toEqual(keysBefore);
  });

  it('falls back to the skills match when the embedding call fails', async () => {
    const k = await seedJob({ title: 'Analyst', structured_metadata: { tech_stack: ['Kafka', 'Python'] } });
    await seedJob({ title: 'Chef', structured_metadata: { tech_stack: ['Bread'] } });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    const res = await preview({ text: RESUME });
    expect(res.statusCode).toBe(200);
    expect(res.json().mode).toBe('keyword');
    expect(res.json().matches.map((m: any) => m.id)).toEqual([k]);
  });

  it('allows 5 an hour per client and then says so plainly; another client is unaffected', async () => {
    const ip = '203.0.113.9';
    for (let i = 0; i < 5; i++) expect((await preview({ text: RESUME }, { ip })).statusCode).toBe(200);
    const blocked = await preview({ text: RESUME }, { ip });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().code).toBe('rate_limited');
    expect(blocked.headers['retry-after']).toBe('3600');
    expect((await preview({ text: RESUME }, { ip: '203.0.113.10' })).statusCode).toBe(200);
  });

  it('allows 20 a day', async () => {
    const ip = '203.0.113.20';
    await preview({ text: RESUME }, { ip });
    await redis.unlink(...(await redis.keys('ratelimit:match-preview-1h:*')));
    await redis.set((await redis.keys('ratelimit:match-preview-1d:*'))[0], '20');
    expect((await preview({ text: RESUME }, { ip })).statusCode).toBe(429);
  });
});
