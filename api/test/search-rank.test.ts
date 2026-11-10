import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint, resetCompanyIndex } from '../src/app';
import { DB, pool } from '../src/db';
import { newJobsSince } from '../src/saas/follows';
import { resetWarm } from '../src/warm';

// Ranked free-text search against a real Postgres (the default vitest config: a throwaway database only).
let testJwt: string;
app.addHook('onRequest', async (request) => {
  if (!request.headers.authorization && testJwt) request.headers.authorization = `Bearer ${testJwt}`;
});
beforeAll(async () => {
  await app.ready();
  testJwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
});
beforeEach(async () => {
  resetCompanyIndex();
  resetWarm();
  await pool.query('TRUNCATE TABLE job_reports, jobs, client_nodes, hiring_telemetry, company_intelligence, discovered_boards CASCADE');
});
afterEach(() => vi.restoreAllMocks());

let n = 0;
const seed = async (title: string, o: { stack?: string[]; desc?: string; company?: string; cities?: string[]; posted?: number } = {}) => {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, cleaned_description, structured_metadata, posted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() - ($8 || ' days')::interval)`,
    [id, computeJobFingerprint(`https://boards.greenhouse.io/r/${id}`), o.company ?? `Co ${n++}`, title, `https://boards.greenhouse.io/r/${id}`,
      o.desc ?? null, JSON.stringify({ tech_stack: o.stack ?? [] }), String(o.posted ?? 1)]);
  if (o.cities) await pool.query('UPDATE jobs SET cities = $2 WHERE id = $1', [id, o.cities]);
  return id;
};
const get = async (qs: string) => (await app.inject({ method: 'GET', url: `/v1/jobs?${qs}&anywhere=1` })).json();
const titles = async (qs: string) => (await get(qs)).jobs.map((j: any) => j.title);

describe('ranked search', () => {
  it('puts every word in the title before skills before the text, and never matches java inside javascript', async () => {
    await seed('Backend Engineer', { desc: 'We use Python and Django.' });
    await seed('Platform Engineer', { stack: ['Python', 'Django'] });
    await seed('Python Django Developer');
    await seed('Python Developer', { desc: 'JavaScript Django' });
    await seed('JavaScript Developer');
    expect((await titles('q=python%20django'))[0]).toBe('Python Django Developer');
    // all in the title; all in title + skills; one in the title, one in the text; all in the text
    expect(await titles('q=python%20django')).toEqual(['Python Django Developer', 'Platform Engineer', 'Python Developer', 'Backend Engineer']);
    expect(await titles('q=java')).toEqual([]);
  });

  it('expands a synonym with the typed word first and says so', async () => {
    await seed('Azure API Management Engineer');
    await seed('APIM Developer');
    await seed('Azure Developer');
    const res = await get('q=azure%20apim');
    expect(res.jobs.map((j: any) => j.title).slice(0, 2).sort()).toEqual(['APIM Developer', 'Azure API Management Engineer']);
    expect(res.search.expanded).toEqual(expect.arrayContaining([{ from: 'azure apim', to: 'apim' }, { from: 'azure apim', to: 'azure api management' }]));
    expect(res.search.mode).toBe('all');
  });

  it('returns the best partial matches (never an empty page) with the words\' job counts and suggestions', async () => {
    await seed('Azure Developer');
    await seed('Azure Architect');
    await seed('Python Developer');
    const res = await get('q=azure%20python%20rust');
    expect(res.search.mode).toBe('partial');
    expect(res.jobs.length).toBe(3);
    expect(res.search.terms).toEqual([{ term: 'azure', jobs: 2 }, { term: 'python', jobs: 1 }, { term: 'rust', jobs: 0 }]);
    expect(res.search.suggestions).toContain('azure python');
    expect(res.total).toBe(3); // every job with any word: the list and the count come from one set
  });

  it('count and list agree, with filters applied to both', async () => {
    for (let i = 0; i < 7; i++) await seed(`Kafka Engineer ${i}`, { company: `K${i}` });
    await pool.query(`UPDATE jobs SET workplace_type = 'remote' WHERE title IN ('Kafka Engineer 0', 'Kafka Engineer 1', 'Kafka Engineer 2')`);
    const all = await get('q=kafka');
    expect([all.jobs.length, all.total]).toEqual([7, 7]);
    const remote = await get('q=kafka&workplace_type=remote');
    expect([remote.jobs.length, remote.total]).toEqual([3, 3]);
    const page = await get('q=kafka&limit=2');
    expect([page.jobs.length, page.total, page.has_more]).toEqual([2, 7, true]);
  });

  it('pages in one stable order', async () => {
    for (let i = 0; i < 9; i++) await seed(`Go Developer ${i}`, { posted: i + 1 });
    const a = (await get('q=go%20developer&limit=4')).jobs.map((j: any) => j.id);
    const b = (await get('q=go%20developer&limit=4&offset=4')).jobs.map((j: any) => j.id);
    const c = (await get('q=go%20developer&limit=9')).jobs.map((j: any) => j.id);
    expect([...a, ...b]).toEqual(c.slice(0, 8));
  });

  it('a typed city ranks the jobs of that city first; it is a word, not a filter', async () => {
    await seed('React Developer', { cities: ['mumbai'] });
    await seed('React Developer Lead', { cities: ['pune'] });
    const res = await get('q=react%20developer%20pune');
    expect(res.jobs[0].title).toBe('React Developer Lead');
    expect(res.jobs).toHaveLength(2);
    expect(res.search.mode).toBe('partial');
  });

  it('must_skills is the only hard skill requirement; typed words and the old skills param only score', async () => {
    await seed('Data Engineer', { stack: ['Python', 'Spark'] });
    await seed('Data Engineer II', { stack: ['Scala'] });
    expect(await titles('q=data%20engineer&must_skills=python')).toEqual(['Data Engineer']);
    expect((await titles('q=data%20engineer&skills=python')).sort()).toEqual(['Data Engineer', 'Data Engineer II']);
    expect((await titles('q=data%20engineer&skills=python'))[0]).toBe('Data Engineer');
  });

  it('answers with what it has when the budget runs out (search.partial), instead of failing', async () => {
    await seed('Python Developer');
    await seed('Backend Engineer', { desc: 'python everywhere' });
    const real = DB.read.bind(DB);
    vi.spyOn(DB, 'read').mockImplementation(((sql: string) => {
      const st: any = real(sql);
      if (!/ t1 AS /.test(sql)) return st; // only the two-tier retrieval "times out"; the title-only retry runs
      return { bind: (...a: any[]) => ({ ...st.bind(...a), allUsingIndex: async () => { throw Object.assign(new Error('canceling statement'), { code: '57014' }); } }) };
    }) as any);
    const res = await get('q=python');
    expect(res.search.partial).toBe(true);
    expect(res.jobs.map((j: any) => j.title)).toEqual(['Python Developer']);
  });

  it('a very common word: first page from the newest jobs, the count an estimate labelled total_capped (nothing walks every match)', async () => {
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, structured_metadata, posted_at)
       SELECT gen_random_uuid(), 'fp' || g, 'Co ' || g, 'Engineer ' || g, 'https://boards.greenhouse.io/r/' || g, '{}', NOW() - (g || ' minutes')::interval
       FROM generate_series(1, 12000) g`);
    await pool.query('ANALYZE jobs');
    const t0 = Date.now();
    const res = await get('q=engineer&limit=5');
    expect(res.jobs.map((j: any) => j.title)).toEqual(['Engineer 1', 'Engineer 2', 'Engineer 3', 'Engineer 4', 'Engineer 5']);
    expect(res.total_capped).toBe(true);
    expect(res.total).toBeGreaterThanOrEqual(1000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('a saved-search alert matches the jobs the search lists as full matches', async () => {
    await seed('Kubernetes Platform Engineer');
    await seed('K8s Developer');
    await seed('Python Developer', { desc: 'We deploy to kubernetes' });
    await seed('Python Developer');
    await seed('Software Development Manager');
    for (const q of ['kubernetes', 'k8s developer', 'python developer', 'developer']) {
      const res = await get(`q=${encodeURIComponent(q)}&limit=50`);
      const listed = res.jobs.map((j: any) => j.id);
      const alerted = (await newJobsSince({ kind: 'search', params: { q } }, new Date(0), 50)).map((j) => j.job_id);
      // a thin search appends partial matches below the full ones, which are not alerted: the alert is the full matches, the list's head
      expect(listed.slice(0, alerted.length).sort(), q).toEqual(alerted.sort());
      if (res.search.mode === 'all') expect(alerted.length, q).toBe(listed.length);
    }
  });

  it('keeps sort=recent and the no-text feed', async () => {
    await seed('Python Developer', { posted: 5 });
    await seed('Python Backend Developer', { posted: 1 });
    expect(await titles('q=python&sort=recent')).toEqual(['Python Backend Developer', 'Python Developer']);
    const feed = await get('company=Co');
    expect(feed.search).toBeUndefined();
  });
});
