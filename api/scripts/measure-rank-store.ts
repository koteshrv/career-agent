/**
 * Measures stored ranking on a THROWAWAY database with synthetic jobs (never point DATABASE_URL at a real one: it creates
 * the schema and inserts ~N jobs). Prints: the build's wall time and rows kept, rows and bytes per user, the cost of the
 * old "join job_embeddings for every scanned row" scan against the new "embeddings for floor survivors only" one, and the
 * time of a Rank all page read.
 *
 *   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55633/postgres REDIS_URL=redis://127.0.0.1:56579 \
 *     npx tsx scripts/measure-rank-store.ts [jobs=60000]
 *
 * Synthetic corpus: 30 titles, a 60-skill pool, 3-8 skills a job, random 768-d embeddings, India, 60 days. It shows the
 * shape (scan cost, survivors, bytes), not the Pi's absolute seconds: scale by the Pi's ratio (docs/ESTIMATE_VALIDATION.md).
 */
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import { hardFilters } from '../src/saas/matching';
import { runRankScoring } from '../src/saas/rank-worker';
import { rankedPage } from '../src/saas/matching';
import { floorFor, stageBatch } from '../src/saas/rank-store';
import { normalizeProfile } from '../src/saas/profile';

const N = parseInt(process.argv[2] ?? '60000', 10);
const SKILLS = Array.from({ length: 60 }, (_, i) => ['python', 'java', 'go', 'rust', 'react', 'node', 'aws', 'docker', 'kafka', 'sql', 'spark', 'airflow'][i % 12] + (i >= 12 ? String(Math.floor(i / 12)) : ''));
const TITLES = Array.from({ length: 30 }, (_, i) => ['Backend Engineer', 'Data Engineer', 'Frontend Developer', 'DevOps Engineer', 'ML Engineer', 'QA Analyst'][i % 6] + (i >= 6 ? ` ${['I', 'II', 'III', 'Lead'][i % 4]}` : ''));
const ms = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)} s`;

async function main() {
  await migrate();
  await pool.query('TRUNCATE jobs, users CASCADE');
  let t = Date.now();
  await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, location, country_code, workplace_type, structured_metadata, created_at, status)
     SELECT gen_random_uuid(), md5(i::text), 'Co ' || (i % 3000), ($1::text[])[1 + i % 30], 'https://x.test/' || i, 'Bengaluru, India', 'IN',
            (ARRAY['onsite','hybrid','remote'])[1 + i % 3],
            jsonb_build_object('required_skills', (SELECT jsonb_agg(($2::text[])[1 + ((i * 7 + k * 13) % 60)]) FROM generate_series(1, 3 + i % 6) k)),
            now() - (i % 86400) * interval '60 seconds', 'active'
     FROM generate_series(1, $3) i`, [TITLES, SKILLS, N]
  );
  console.log(`seeded ${N} jobs in ${ms(t)}`);
  await pool.query('DROP INDEX IF EXISTS idx_job_embeddings_hnsw'); // the build never uses it; inserting 768-d rows into it is the slow part
  t = Date.now();
  await pool.query(
    `INSERT INTO job_embeddings (job_id, model, dims, embedding, input_hash)
     SELECT id, 'synthetic', 768, (SELECT array_agg(random()::float4) FROM generate_series(1, 768))::vector, 'x' FROM jobs`
  );
  console.log(`embedded ${N} jobs in ${ms(t)} (the corpus the old Pro scan joined)`);
  await pool.query('ANALYZE jobs; ANALYZE job_embeddings');

  const { rows: [u] } = await pool.query("INSERT INTO users (email, email_verified) VALUES ('m@example.com', TRUE) RETURNING id");
  const profile = normalizeProfile({ skills: ['python', 'aws', 'docker', 'sql', 'kafka', 'spark'], target_roles: ['Backend Engineer', 'Data Engineer'], locations: [], excludes: [], min_score: 60, digest_enabled: false, country: 'IN', total_yoe: 4 } as never);
  const vec = `[${Array.from({ length: 768 }, () => Math.random().toFixed(4)).join(',')}]`;
  const floor = floorFor(profile.min_score);

  // Old shape: every scanned row joined to job_embeddings, scored in JS (Pro's 242 s on the Pi).
  const params: unknown[] = [vec]; const next = (v: unknown) => `$${params.push(v)}`;
  t = Date.now();
  const old = await pool.query(
    `SELECT j.id, j.title, j.skills, j.yoe_min, j.yoe_max, j.seniority, 1 - (e.embedding <=> $1::vector) AS sim FROM jobs j
     LEFT JOIN job_embeddings e ON e.job_id = j.id WHERE ${hardFilters(profile, next)} AND j.hidden_reason IS NULL`, params
  );
  stageBatch(profile, old.rows, floor);
  console.log(`OLD  join embeddings for all ${old.rowCount} scanned rows: ${ms(t)}`);

  // New shape: the real worker code. Columns first, embeddings for floor survivors only.
  await pool.query("INSERT INTO user_rank_state (user_id, profile_hash, state, build_version, started_at) VALUES ($1, 'h', 'building', 1, now())", [u.id]);
  t = Date.now();
  const r = await runRankScoring(pool, { userId: u.id, profile, databaseUrl: '', mode: 'build', hash: 'h', version: 1, floor, profileVec: vec, cursor: null, lagS: 0 });
  console.log(`NEW  build (scanned ${r.scanned}, stored ${r.stored}, swapped ${r.swapped}): ${ms(t)}`);

  const q = (sql: string) => pool.query(sql, [u.id]).then((x) => x.rows[0]);
  const { n } = await q('SELECT count(*)::int AS n FROM user_rank_scores WHERE user_id = $1');
  const sz = await pool.query(`SELECT pg_table_size('user_rank_scores') AS t, pg_indexes_size('user_rank_scores') AS i`);
  const col = await q('SELECT sum(pg_column_size(r.*))::int AS b FROM user_rank_scores r WHERE user_id = $1');
  console.log(`STORE ${n} rows for this user; heap+toast ${sz.rows[0].t} B, indexes ${sz.rows[0].i} B, per row ${((+sz.rows[0].t + +sz.rows[0].i) / n).toFixed(0)} B total, ${(col.b / n).toFixed(0)} B tuple data`);
  console.log(`      per user at the cap (10000 rows): ~${(((+sz.rows[0].t + +sz.rows[0].i) / n) * 10000 / 1e6).toFixed(1)} MB`);

  t = Date.now();
  const page = await rankedPage(u.id, profile, {}, 0, 50, 1);
  console.log(`READ first page of 50 (${page.ids.length} ids, has_more ${page.has_more}): ${Date.now() - t} ms`);
  t = Date.now();
  await rankedPage(u.id, profile, { workplace_type: 'remote' }, 100, 50, 1);
  console.log(`READ filtered page (workplace_type=remote, offset 100): ${Date.now() - t} ms`);

  // Incremental: 2000 fresh jobs, scored from the cursor.
  await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, location, country_code, structured_metadata, status)
     SELECT gen_random_uuid(), md5('n' || i::text), 'New', ($1::text[])[1 + i % 30], 'https://y.test/' || i, 'Bengaluru, India', 'IN',
            jsonb_build_object('required_skills', jsonb_build_array('python', 'aws', 'docker')), 'active' FROM generate_series(1, 2000) i`, [TITLES]
  );
  const st = (await pool.query("SELECT scored_through::text AS ts, scored_through_id AS id FROM user_rank_state WHERE user_id = $1", [u.id])).rows[0];
  t = Date.now();
  const inc = await runRankScoring(pool, { userId: u.id, profile, databaseUrl: '', mode: 'incremental', hash: 'h', version: 1, floor, profileVec: vec, cursor: { ts: st.ts, id: st.id }, lagS: 0 });
  console.log(`INCR 2000 new jobs: scanned ${inc.scanned}, stored ${inc.stored}: ${ms(t)}`);
  await pool.end();
  process.exit(0); // the redis client imported by matching.ts would keep the process alive
}
main().catch((e) => { console.error(e); process.exit(1); });
