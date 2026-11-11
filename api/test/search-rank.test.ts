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
    const res = await get('q=apim');
    expect(res.jobs.map((j: any) => j.title).sort()).toEqual(['APIM Developer', 'Azure API Management Engineer']);
    expect(res.search.expanded).toEqual([{ from: 'apim', to: 'azure api management' }]);
    expect(res.search.mode).toBe('all');
    // typed together it is two words: the job with both first, then the partials (a job with one of them)
    const two = await get('q=azure%20apim');
    expect(two.jobs[0].title).toBe('Azure API Management Engineer');
    expect(two.search.mode).toBe('partial');
    expect(two.search.full_matches).toBe(1);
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

  // ---- `azure apim` + a country: the thin full-match case the live site got wrong (one job, no partials, no notice) ----
  const seedIndia = async () => {
    // 2 jobs have both words; 25 say apim only; 30 say azure only; 40 of each in the US (the filter must keep them out).
    for (let i = 0; i < 2; i++) await seed(`Azure APIM Engineer ${i}`, { company: `Full${i}` });
    for (let i = 0; i < 25; i++) await seed(`APIM Developer ${i}`, { company: `Apim${i}`, posted: i + 2 });
    for (let i = 0; i < 30; i++) await seed(`Azure Cloud Engineer ${i}`, { company: `Az${i}`, posted: i + 2 });
    for (let i = 0; i < 40; i++) { await seed(`APIM Lead US ${i}`, { company: `US${i}` }); await seed(`Azure Admin US ${i}`, { company: `UZ${i}` }); }
    await pool.query(`UPDATE jobs SET country_code = CASE WHEN title LIKE '% US %' THEN 'US' ELSE 'IN' END`);
  };
  const full = (res: any) => res.search.full_matches ?? res.jobs.length;

  it('azure apim + country: full matches first, then partials, at least a page, mode partial', async () => {
    await seedIndia();
    const res = await get('q=azure%20apim&country=IN&limit=20');
    expect(res.jobs.length).toBeGreaterThanOrEqual(20);
    expect(res.search.mode).toBe('partial');
    expect(res.search.full_matches).toBe(2);
    expect(res.jobs.slice(0, 2).map((j: any) => j.title).sort()).toEqual(['Azure APIM Engineer 0', 'Azure APIM Engineer 1']);
    expect(res.jobs.every((j: any) => j.country_code === 'IN')).toBe(true);
    expect(res.search.suggestions.length).toBeGreaterThan(0);
    expect(res.total).toBe(57); // every India job with any word: the count is the list's set
    // the rarer word (apim) ranks its partials above the common word's
    expect(res.jobs.slice(2, 12).every((j: any) => /^APIM Developer/.test(j.title))).toBe(true);
  });

  it('azure apim + country still answers when the text tier runs out of time (cold cache): the cheap word-only plan fills the page', async () => {
    await seedIndia();
    const real = DB.read.bind(DB);
    // The expensive statement is a retrieval whose condition holds the multi-word synonym phrase (a lossy GIN recheck); words-only ones
    // pass. The ranking flags bind that phrase twice (stemmed + literal), so a third occurrence is the condition.
    vi.spyOn(DB, 'read').mockImplementation(((sql: string) => {
      const st: any = real(sql);
      if (!/ t1 AS /.test(sql)) return st;
      return { bind: (...a: any[]) => ({ ...st.bind(...a), allUsingIndex: async (o: any) => {
        if (a.filter((x) => x === 'azure api management').length > 2) throw Object.assign(new Error('canceling statement'), { code: '57014' });
        return st.bind(...a).allUsingIndex(o);
      } }) };
    }) as any);
    const res = await get('q=azure%20apim&country=IN&limit=20');
    expect(res.jobs.length).toBeGreaterThanOrEqual(20);
    expect(res.search.partial).toBe(true);
    expect(res.search.mode).toBe('partial');
    expect(res.jobs.slice(0, 2).map((j: any) => j.title).sort()).toEqual(['Azure APIM Engineer 0', 'Azure APIM Engineer 1']);
  });

  it('two rare words, one rare + one common word: partials fill the page, rarer word first', async () => {
    for (let i = 0; i < 3; i++) await seed(`Rustacean ${i}`, { company: `R${i}` });
    for (let i = 0; i < 3; i++) await seed(`Zigger ${i}`, { company: `Z${i}` });
    for (let i = 0; i < 30; i++) await seed(`Backend Developer ${i}`, { company: `B${i}` });
    await seed('Rustacean Zigger Developer', { company: 'Both' });
    const two = await get('q=rustacean%20zigger&limit=20');
    expect(two.search.mode).toBe('partial');
    expect(two.jobs[0].title).toBe('Rustacean Zigger Developer');
    expect(two.jobs).toHaveLength(7); // 1 full + 3 + 3 partials, nothing with neither word
    const mixed = await get('q=rustacean%20developer&limit=20');
    expect(mixed.search.mode).toBe('partial');
    expect(mixed.jobs[0].title).toBe('Rustacean Zigger Developer'); // both words
    expect(mixed.jobs.slice(1, 4).every((j: any) => /^Rustacean/.test(j.title))).toBe(true); // the rare word's partials before the common word's
    expect(mixed.jobs.length).toBeGreaterThanOrEqual(20);
  });

  it('a country filter keeps partial matches inside the country, and the count agrees with the list', async () => {
    await seed('Kafka Streams Engineer', { company: 'A' });
    await seed('Kafka Developer', { company: 'B' });
    await seed('Streams Engineer', { company: 'C' });
    await seed('Kafka Streams Engineer', { company: 'D' });
    await pool.query(`UPDATE jobs SET country_code = 'US' WHERE company = 'D'`);
    await pool.query(`UPDATE jobs SET country_code = 'IN' WHERE company <> 'D'`);
    const res = await get('q=kafka%20streams&country=IN');
    expect(res.jobs.map((j: any) => j.company).sort()).toEqual(['A', 'B', 'C']);
    expect(full(res)).toBe(1);
    expect(res.total).toBe(3);
  });

  it('keeps sort=recent and the no-text feed', async () => {
    await seed('Python Developer', { posted: 5 });
    await seed('Python Backend Developer', { posted: 1 });
    expect(await titles('q=python&sort=recent')).toEqual(['Python Backend Developer', 'Python Developer']);
    const feed = await get('company=Co');
    expect(feed.search).toBeUndefined();
  });
});
