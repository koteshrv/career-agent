import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint, resetCompanyIndex } from '../src/app';
import { filtersFromParams } from '../src/search/nlquery';
import { pool } from '../src/db';
import { resetWarm } from '../src/warm';

// Every /v1/jobs filter, with and without free text: the list, the total and the has_more flag come from one where-builder, and a
// filter set as a plain query param (what the web sends) is applied by the API, not left to the page. Throwaway database only.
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

type J = { title: string; company: string; country: string; wt: string; cities: string[] | null; yoe: [number | null, number | null]; sen: string; cat: string | null; emp: string; days: number; skills: string[] | null; ats?: string;
  /** pay: [min, max, currency, period]; notice: days */ pay?: [number, number | null, string, string | null]; notice?: number };
const DEFAULT: J = { title: '', company: '', country: 'IN', wt: 'onsite', cities: ['Pune'], yoe: [2, 5], sen: 'mid', cat: 'software_engineering', emp: 'full_time', days: 1, skills: ['python'] };
const rows: Partial<J>[] = [
  { title: 'Backend Engineer', company: 'Alpha', pay: [1_200_000, 1_800_000, 'INR', 'year'], notice: 30 },
  { title: 'Senior Backend Engineer', company: 'Beta', sen: 'senior', yoe: [6, 10], cities: ['Bengaluru'], pay: [3_000_000, null, 'INR', 'year'], notice: 90 },
  { title: 'Data Engineer', company: 'Gamma', cat: 'data_ai', wt: 'remote', skills: ['python', 'spark'], cities: ['Mumbai'], notice: 0 },
  { title: 'Backend Engineer Intern', company: 'Delta', sen: 'intern', yoe: [0, 1], emp: 'internship', days: 40, cities: ['Pune'], pay: [25_000, null, 'INR', 'month'] },
  { title: 'Platform Engineer', company: 'Epsilon Labs', country: 'US', cities: ['Austin'], wt: 'hybrid', skills: ['go'], days: 9, pay: [150_000, null, 'USD', 'year'] },
  { title: 'Staff Engineer', company: 'Zeta', sen: 'lead', yoe: [10, null], emp: 'contract', cities: ['Delhi'], skills: ['java', 'python'], days: 3, pay: [40, 60, 'INR', null] },
  { title: 'QA Engineer', company: 'Eta', cat: 'qa_testing', yoe: [null, null], skills: null, cities: null, days: 20 },
  { title: 'Engineer', company: 'Theta', cat: null, yoe: [3, 4], skills: ['python'], days: 2, ats: 'lever' },
];
let all: J[] = [];
beforeEach(async () => {
  all = rows.map((r) => ({ ...DEFAULT, ...r }));
  for (const j of all) {
    const id = crypto.randomUUID();
    // seniority, yoe, category, skills and cities are columns derived from structured_metadata by a trigger
    const meta = { seniority: j.sen, yoe_min: j.yoe[0], yoe_max: j.yoe[1], job_category: j.cat, tech_stack: j.skills ?? [], cities: j.cities ?? [],
      ...(j.pay ? { salary_min: j.pay[0], salary_max: j.pay[1], currency: j.pay[2], salary_period: j.pay[3] } : {}), ...(j.notice !== undefined ? { notice_period_days: j.notice } : {}) };
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, country_code, workplace_type, location, employment_type, ats_provider, structured_metadata, posted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, NOW() - ($12 || ' days')::interval)`,
      [id, computeJobFingerprint(`https://boards.greenhouse.io/r/${id}`), j.company, j.title, `https://boards.greenhouse.io/r/${id}`, j.country, j.wt,
        j.cities ? `${j.cities[0]}, ${j.country === 'IN' ? 'India' : 'USA'}` : null, j.emp, j.ats ?? 'greenhouse', JSON.stringify(meta), String(j.days)]);
    if (!j.skills) await pool.query('UPDATE jobs SET skills = NULL WHERE id = $1', [id]);
    if (!j.cities) await pool.query('UPDATE jobs SET cities = NULL WHERE id = $1', [id]);
  }
});

const get = async (qs: string) => (await app.inject({ method: 'GET', url: `/v1/jobs?${qs}&anywhere=1&limit=50` })).json();
// A filter and the jobs it must keep (by company), judged here in plain JS from the seed.
// Pay in LPA as the card shows it: rupees per year or month, or a bare figure under 1,000 (already lakhs); anything else is unknown and passes.
const lpa = (j: J): [number, number | null] | null => {
  if (!j.pay || j.pay[2] !== 'INR') return null;
  const [lo, hi, , per] = j.pay, k = per === 'month' ? 12 : 1, f = (n: number) => (per === null && lo < 1000 ? n : Math.round((n * k) / 1e4) / 10);
  return [f(lo), hi && hi > lo ? f(hi) : null];
};
const CASES: [string, string, (j: J) => boolean][] = [
  ['country', 'country=IN', (j) => j.country === 'IN'],
  ['country list', 'country=IN,US', () => true],
  ['workplace_type', 'workplace_type=remote', (j) => j.wt === 'remote'],
  ['posted_within_days', 'posted_within_days=7', (j) => j.days <= 7],
  ['cities (param)', 'cities=Pune,Mumbai', (j) => !!j.cities?.some((c) => ['Pune', 'Mumbai'].includes(c))],
  ['yoe_min', 'yoe_min=8', (j) => j.yoe[0] === null || j.yoe[1] === null || j.yoe[1] >= 8],
  ['yoe_max', 'yoe_max=1', (j) => j.yoe[0] === null || j.yoe[0] <= 1],
  ['yoe range', 'yoe_min=3&yoe_max=5', (j) => (j.yoe[0] === null || j.yoe[0] <= 5) && (j.yoe[1] === null || j.yoe[1] >= 3)],
  ['seniority', 'seniority=senior', (j) => j.sen === 'senior'],
  ['seniority list', 'seniority=mid,senior', (j) => ['mid', 'senior'].includes(j.sen)],
  ['job_category', 'job_category=data_ai', (j) => j.cat === 'data_ai'],
  ['job_category list', 'job_category=data_ai,qa_testing', (j) => j.cat !== null && ['data_ai', 'qa_testing'].includes(j.cat)],
  ['employment_type', 'employment_type=contract', (j) => j.emp === 'contract'],
  ['must_skills', 'must_skills=python,spark', (j) => !!j.skills?.includes('python') && j.skills.includes('spark')],
  ['company', 'company=alpha', (j) => j.company.toLowerCase().includes('alpha')],
  ['exclude', 'exclude=intern', (j) => !/intern/i.test(j.title)],
  ['salary_lpa_min', 'salary_lpa_min=20', (j) => { const p = lpa(j); return !p || (p[1] ?? p[0]) >= 20; }],
  ['salary_lpa_max', 'salary_lpa_max=10', (j) => { const p = lpa(j); return !p || p[0] <= 10; }],
  ['notice_max_days', 'notice_max_days=30', (j) => j.notice === undefined || j.notice <= 30],
  ['ats_provider', 'ats_provider=lever', (j) => j.ats === 'lever'],
  ['combined', 'country=IN&seniority=mid&yoe_max=4&posted_within_days=30', (j) => j.country === 'IN' && j.sen === 'mid' && (j.yoe[0] === null || j.yoe[0] <= 4) && j.days <= 30],
];

describe('every filter applies to the list and the count alike', () => {
  for (const withText of [false, true]) for (const [name, qs, keep] of CASES) {
    it(`${name}${withText ? ' + free text' : ''}`, async () => {
      const res = await get(`${qs}${withText ? '&q=engineer' : ''}`);
      // text "engineer" is in every title but "Data Engineer"'s sibling rows alike: the expected set is the filter alone, with the title word `engineer`
      const want = all.filter((j) => keep(j) && (!withText || /engineer/i.test(j.title)) &&
        // job_category with text: an unenriched job (no category) passes (its text decides)
        (name !== 'job_category' || true)).map((j) => j.company);
      const wantWithNull = name.startsWith('job_category') && withText ? [...want, ...all.filter((j) => j.cat === null && /engineer/i.test(j.title)).map((j) => j.company)] : want;
      const got = res.jobs.map((j: any) => j.company);
      expect([...got].sort(), name).toEqual([...new Set(wantWithNull)].sort());
      expect(res.total, `${name} total`).toBe(got.length);
      expect(res.has_more).toBe(false);
    });
  }

  it('the count request (limit=1) says the same as the list', async () => {
    for (const [name, qs] of CASES) {
      const list = await get(`${qs}&q=engineer`);
      const one = (await app.inject({ method: 'GET', url: `/v1/jobs?${qs}&q=engineer&anywhere=1&limit=1` })).json();
      expect(one.total, name).toBe(list.total);
    }
  });

  it('a filter alone (no text, no nl) is applied, not served from the default feed', async () => {
    const res = await get('seniority=senior');
    expect(res.jobs.map((j: any) => j.company)).toEqual(['Beta']);
  });

  it('a country plus a plain-param filter is not served from the country-only cache', async () => {
    await get('country=IN');
    const res = await get('country=IN&seniority=senior');
    expect(res.jobs.map((j: any) => j.company)).toEqual(['Beta']);
  });

  it('explicit params win over the same filter in nl=', async () => {
    const res = await get('nl=senior%20engineer&seniority=intern');
    expect(res.jobs.map((j: any) => j.company)).toEqual(['Delta']);
  });

  it('seniority: single value still works', async () => {
    const res = await get('seniority=senior');
    expect(res.jobs.map((j: any) => j.company)).toEqual(['Beta']);
  });

  it('seniority: two values return the union', async () => {
    const res = await get('seniority=senior,intern');
    expect(res.jobs.map((j: any) => j.company).sort()).toEqual(['Beta', 'Delta']);
  });

  it('seniority: invalid value ignored, filter dropped if none valid', async () => {
    const res1 = await get('seniority=senior,invalid!@#');
    expect(res1.jobs.map((j: any) => j.company)).toEqual(['Beta']);
    const res2 = await get('seniority=invalid!@#');
    expect(res2.jobs.length).toBe(all.length);
  });

  it('job_category: single value still works', async () => {
    const res = await get('job_category=data_ai');
    expect(res.jobs.map((j: any) => j.company)).toEqual(['Gamma']);
  });

  it('job_category: two values return the union', async () => {
    const res = await get('job_category=data_ai,qa_testing');
    expect(res.jobs.map((j: any) => j.company).sort()).toEqual(['Eta', 'Gamma']);
  });

  it('job_category: invalid value ignored, filter dropped if none valid', async () => {
    const res1 = await get('job_category=data_ai,invalid!@#');
    expect(res1.jobs.map((j: any) => j.company)).toEqual(['Gamma']);
    const res2 = await get('job_category=invalid!@#');
    expect(res2.jobs.length).toBe(all.length);
  });

  it('list in cache key: cache keys differ for different lists and are order-insensitive', async () => {
    const resA = await get('seniority=intern,senior');
    const resB = await get('seniority=senior,intern');
    expect(resA.jobs).toEqual(resB.jobs);

    const nlfA = filtersFromParams({ seniority: 'intern,senior' });
    const nlfB = filtersFromParams({ seniority: 'senior,intern' });
    const nlfC = filtersFromParams({ seniority: 'senior' });
    expect(JSON.stringify(nlfA)).toBe(JSON.stringify(nlfB));
    expect(JSON.stringify(nlfA)).not.toBe(JSON.stringify(nlfC));
  });
});
