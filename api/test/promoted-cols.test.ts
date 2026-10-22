import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pool } from '../src/db';

// 0030: jobs_promote_cols derives core_title..cities from structured_metadata.
async function insert(meta: unknown): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, raw_description, structured_metadata)
     VALUES ($1, $2, 'Co', 'Engineer', $3, 'posting text', $4::jsonb)`,
    [id, id.replace(/-/g, '').padEnd(64, '0'), `https://x.test/${id}`, JSON.stringify(meta)]
  );
  return id;
}
const COLS = 'core_title, job_category, seniority, yoe_min, yoe_max, skills, cities';
const row = async (id: string) => (await pool.query(`SELECT ${COLS} FROM jobs WHERE id = $1`, [id])).rows[0];

const V2 = {
  schema_version: 2, core_title: 'Software Engineer', job_category: 'software_engineering', seniority: 'senior',
  yoe_min: 5, yoe_max: 8, tech_stack: ['Python', ' React ', 'python'], required_skills: ['Communication', 'react', '', 7],
  cities: ['Bengaluru', 'Mumbai'],
};

describe('promoted job columns', () => {
  it('derives every column from v2 metadata (lower-cased, trimmed, de-duplicated skills)', async () => {
    expect(await row(await insert(V2))).toEqual({
      core_title: 'Software Engineer', job_category: 'software_engineering', seniority: 'senior', yoe_min: 5, yoe_max: 8,
      skills: ['communication', 'python', 'react'], cities: ['Bengaluru', 'Mumbai'],
    });
  });

  it('handles v1 metadata and wrong-typed values without failing the insert', async () => {
    expect(await row(await insert({ seniority: 'mid', yoe_min: 2, tech_stack: ['Go'] }))).toEqual({
      core_title: null, job_category: null, seniority: 'mid', yoe_min: 2, yoe_max: null, skills: ['go'], cities: null,
    });
    expect(await row(await insert({ core_title: 5, yoe_min: '3', yoe_max: 1e12, tech_stack: 'Go', cities: {} }))).toEqual({
      core_title: null, job_category: null, seniority: null, yoe_min: null, yoe_max: null, skills: null, cities: null,
    });
    expect(await row(await insert({}))).toMatchObject({ skills: null, yoe_min: null });
  });

  it('recomputes when structured_metadata changes and leaves the columns alone otherwise', async () => {
    const id = await insert(V2);
    await pool.query(`UPDATE jobs SET seniority = 'manual', skills = '{x}' WHERE id = $1`, [id]);
    await pool.query(`UPDATE jobs SET last_verified_at = now(), title = 'Other' WHERE id = $1`, [id]);
    expect(await row(id)).toMatchObject({ seniority: 'manual', skills: ['x'] });
    await pool.query(`UPDATE jobs SET structured_metadata = $2::jsonb WHERE id = $1`, [id, JSON.stringify({ ...V2, seniority: 'lead' })]);
    expect(await row(id)).toMatchObject({ seniority: 'lead', skills: ['communication', 'python', 'react'] });
  });

  it('jobs_promoted_cols (the backfill source) matches the trigger', async () => {
    const id = await insert(V2);
    const { rows } = await pool.query(
      `SELECT (j.core_title, j.job_category, j.seniority, j.yoe_min, j.yoe_max, j.skills, j.cities)
              IS NOT DISTINCT FROM (p.core_title, p.job_category, p.seniority, p.yoe_min, p.yoe_max, p.skills, p.cities) AS same
         FROM jobs j, jobs_promoted_cols(j.structured_metadata) p WHERE j.id = $1`,
      [id]
    );
    expect(rows[0].same).toBe(true);
  });

  it('a promoted-column-only update does not rebuild search_tsv or bump updated_at', async () => {
    const id = await insert(V2);
    const before = (await pool.query(`SELECT search_tsv::text AS t, updated_at FROM jobs WHERE id = $1`, [id])).rows[0];
    await pool.query(`UPDATE jobs SET search_tsv = to_tsvector('sentinel'), core_title = 'Changed' WHERE id = $1`, [id]);
    const after = (await pool.query(`SELECT search_tsv::text AS t, updated_at FROM jobs WHERE id = $1`, [id])).rows[0];
    expect(after.t).toBe("'sentinel':1"); // the trigger left the (sentinel) value alone
    expect(after.updated_at).toEqual(before.updated_at);
    expect((await row(id)).core_title).toBe('Changed');
  });

  it('the backfill script fills rows written without the trigger and touches nothing else', async () => {
    const id = await insert(V2);
    await pool.query(`ALTER TABLE jobs DISABLE TRIGGER jobs_promote_cols`);
    try {
      await pool.query(`UPDATE jobs SET core_title = NULL, skills = NULL, cities = NULL WHERE id = $1`, [id]);
    } finally {
      await pool.query(`ALTER TABLE jobs ENABLE TRIGGER jobs_promote_cols`);
    }
    const tsv = (await pool.query(`SELECT search_tsv::text AS t FROM jobs WHERE id = $1`, [id])).rows[0].t;
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(new URL('../scripts/backfill_promoted_cols.sql', import.meta.url), 'utf-8');
    const update = sql.slice(sql.indexOf('UPDATE jobs'), sql.indexOf('-- Verify'))
      .replace(':lo::uuid', "'00000000-0000-0000-0000-000000000000'::uuid").replaceAll(':hi::uuid', 'NULL::uuid');
    await pool.query(update);
    expect(await row(id)).toMatchObject({ core_title: 'Software Engineer', cities: ['Bengaluru', 'Mumbai'] });
    expect((await pool.query(`SELECT search_tsv::text AS t FROM jobs WHERE id = $1`, [id])).rows[0].t).toBe(tsv);
  });
});
