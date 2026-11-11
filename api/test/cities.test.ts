import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';
import { resetWarm } from '../src/warm';

describe('GET /v1/cities', () => {
  beforeAll(async () => { await app.ready(); });
  beforeEach(async () => { resetWarm(); await pool.query('TRUNCATE TABLE jobs CASCADE'); });
  const seed = async (cc: string, cities: string[], n: number) => {
    for (let i = 0; i < n; i++) {
      const id = crypto.randomUUID();
      await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, url, country_code, structured_metadata) VALUES ($1,$2,'C','T',$3,$4,$5)`,
        [id, id.replace(/-/g, ''), `https://x/${id}`, cc, JSON.stringify({ cities })]);
    }
  };
  it('orders by job count, only the asked country, wrong-country postings do not leak', async () => {
    await seed('GB', ['London'], 5); await seed('GB', ['Manchester'], 3); await seed('GB', ['Sydney'], 2); await seed('AU', ['Sydney'], 4);
    await seed('IN', ['Pune'], 2);
    const uk = (await app.inject({ method: 'GET', url: '/v1/cities?country=gb' })).json();
    expect(uk.cities).toEqual([{ city: 'London', jobs: 5 }, { city: 'Manchester', jobs: 3 }]);
    expect((await app.inject({ method: 'GET', url: '/v1/cities?country=AU' })).json().cities).toEqual([{ city: 'Sydney', jobs: 4 }]);
    expect((await app.inject({ method: 'GET', url: '/v1/cities?country=ZZ' })).json().cities).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/v1/cities' })).statusCode).toBe(400);
  });
});
