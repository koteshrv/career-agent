import type { FastifyInstance } from 'fastify';
import { readPool } from './db';
import { warmCached } from './warm';
import { loadFeatures } from './saas/features';

/**
 * GET /v1/jobs/:id/similar: up to 6 open jobs whose embedding is nearest to this one's (pgvector cosine, the HNSW index of
 * job_embeddings). No model call, no credits, no account: public and edge-cacheable like /v1/jobs/:id/stats. A job without an
 * embedding (or a database without pgvector) answers an empty list. The owner can switch it off (features.similar_jobs_enabled).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOWN = 6;
const CANDIDATES = 40;
const CACHE_MS = 10 * 60_000;

export interface SimilarJob { id: string; title: string; company: string; location: string | null; workplace_type: string | null; country_code: string | null; posted_at: string | null; similarity: number }

/** Pure: drop the job's own group and repeat postings (same company and title), keep the nearest first, at most SHOWN. */
export function pickSimilar<T extends { company: string; title: string; group_id?: string | null }>(rows: T[], ownGroup: string | null): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    if (ownGroup && r.group_id === ownGroup) continue;
    const k = `${r.company.trim().toLowerCase()}|${r.title.trim().toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
    if (out.length === SHOWN) break;
  }
  return out;
}

async function similarTo(id: string): Promise<SimilarJob[]> {
  try {
    const { rows } = await readPool.query(
      `WITH me AS (SELECT embedding, (SELECT group_id FROM jobs WHERE id = $1) AS grp FROM job_embeddings WHERE job_id = $1),
       near AS (SELECT e.job_id, 1 - (e.embedding <=> me.embedding) AS similarity FROM job_embeddings e, me WHERE e.job_id <> $1 ORDER BY e.embedding <=> me.embedding LIMIT $2)
       SELECT j.id, j.title, j.company, j.location, j.workplace_type, j.country_code, j.posted_at, j.group_id, near.similarity
       FROM near JOIN jobs j ON j.id = near.job_id
       WHERE j.status = 'active' AND j.is_flagged = false
       ORDER BY near.similarity DESC`,
      [id, CANDIDATES]
    );
    const own = (await readPool.query('SELECT group_id FROM jobs WHERE id = $1', [id])).rows[0]?.group_id ?? null;
    return pickSimilar(rows, own).map(({ id: i, title, company, location, workplace_type, country_code, posted_at, similarity }) => ({
      id: i, title, company, location, workplace_type, country_code, posted_at: posted_at ? new Date(posted_at).toISOString() : null, similarity: Math.round(Number(similarity) * 1000) / 1000,
    }));
  } catch { return []; } // no pgvector or no embedding: nothing similar to show
}

export async function similarJobsRoutes(app: FastifyInstance) {
  app.get('/v1/jobs/:id/similar', async (request, reply) => {
    const id = String((request.params as { id?: string }).id ?? '').toLowerCase();
    if (!UUID.test(id)) return reply.status(400).send({ error: 'Invalid job id format (expected UUID)' });
    if (!(await loadFeatures()).similar_jobs_enabled) { reply.header('Cache-Control', 'public, max-age=60'); return { job_id: id, jobs: [] }; }
    const jobs = await warmCached(`similar:${id}`, CACHE_MS, () => similarTo(id));
    reply.header('Cache-Control', 'public, max-age=600');
    return { job_id: id, jobs };
  });
}
