import type { FastifyInstance } from 'fastify';
import { getTrustedClientIp, hashClientIp, INDIA_PLACE_SQL_RE, ipCountry, isPrivateIp } from '../app';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { diversify } from './diversify';
import { embedTexts, toVector, vectorReady } from './embed';
import { JOB_ITEM_COLUMNS } from './matching';
import { matchScore, skillSpellings } from './matchscore';
import { SaasError } from './session';

/**
 * POST /v1/match/preview: the landing page's "drop your resume" demo. Anonymous (the Turnstile reader JWT, like the job
 * index), and NOTHING is stored: the resume text lives in this request's memory, is never logged (only its size) and is
 * not a cache key. Skills are found by a fixed vocabulary; the text (cut to EMBED_CHARS) is embedded once and one bounded
 * HNSW query returns the nearest active jobs, India first (or the visitor's country, CF-IPCountry), then the world.
 * Without an embedding (provider down, pgvector missing, no vectors yet) it falls back to jobs.skills && found skills.
 * Limits: 5 an hour and 20 a day per client IP hash.
 */
const MAX_TEXT = 20_000, MIN_TEXT = 40, EMBED_CHARS = 2_000, POOL = 60, TOP = 10, PER_COMPANY = 2;
const EMBED_TIMEOUT_MS = 6_000, DB_TIMEOUT_MS = 3_000;

// ponytail: a hand-kept vocabulary; the top skills of jobs.skills would be fuller, at the cost of a scan on every cold start.
const TERMS = [
  'python','java','javascript','typescript','golang','rust','c++','c#','kotlin','swift','scala','ruby','php','sql','nosql','matlab','bash',
  'react','angular','vue','next.js','node.js','django','flask','fastapi','spring boot','spring','.net','asp.net','rails','laravel','graphql','grpc','html','css','tailwind','redux','android','ios','flutter','react native',
  'aws','azure','gcp','google cloud','docker','kubernetes','terraform','ansible','jenkins','ci/cd','linux','git','github','gitlab','helm','prometheus','grafana',
  'postgresql','postgres','mysql','mongodb','redis','elasticsearch','kafka','rabbitmq','spark','hadoop','airflow','dbt','snowflake','bigquery','redshift','databricks','etl',
  'machine learning','deep learning','nlp','llm','pytorch','tensorflow','scikit-learn','pandas','numpy','computer vision','mlops','generative ai',
  'tableau','power bi','excel','looker','data analysis','statistics','a/b testing',
  'selenium','cypress','playwright','jest','junit','test automation','manual testing',
  'microservices','system design','agile','scrum','jira','devops','sre','cybersecurity','networking',
  'product management','project management','stakeholder management','sap','salesforce','erp','crm',
  'sales','marketing','seo','content writing','b2b','lead generation','customer support','recruitment','payroll','accounting','tally','gst','financial modelling','audit','investment banking','risk management','compliance','supply chain','logistics',
];
const SHOWN: Record<string, string> = { sql: 'SQL', aws: 'AWS', gcp: 'GCP', nlp: 'NLP', llm: 'LLM', css: 'CSS', html: 'HTML', erp: 'ERP', crm: 'CRM', sap: 'SAP', seo: 'SEO', sre: 'SRE', etl: 'ETL', ios: 'iOS', 'ci/cd': 'CI/CD', mlops: 'MLOps', 'b2b': 'B2B', gst: 'GST', php: 'PHP', 'a/b testing': 'A/B testing', 'c#': 'C#', 'c++': 'C++', graphql: 'GraphQL', postgresql: 'PostgreSQL', mongodb: 'MongoDB', javascript: 'JavaScript', typescript: 'TypeScript', github: 'GitHub', gitlab: 'GitLab', fastapi: 'FastAPI', pytorch: 'PyTorch', tensorflow: 'TensorFlow', dbt: 'dbt', grpc: 'gRPC' };
const titleCase = (s: string) => SHOWN[s] ?? s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TERM_RES = TERMS.map((t) => [t, new RegExp(`(?<![a-z0-9+#])${esc(t)}(?![a-z0-9+#])`, 'g')] as const);

/** Vocabulary skills in the text, the most mentioned first (ties: earliest).*/
export function extractSkills(text: string, max = 40): string[] {
  const low = text.toLowerCase();
  return TERM_RES
    .map(([t, re]) => { const m = [...low.matchAll(re)]; return { t, n: m.length, at: m[0]?.index ?? 0 }; })
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.at - b.at)
    .slice(0, max)
    .map((x) => x.t);
}

const COLS = `${JOB_ITEM_COLUMNS}, j.skills, j.seniority, j.yoe_min, j.yoe_max`;
const BASE = `j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL`;
// The country as SQL on parameter $n: India also takes a null country with an Indian place name (as the For you filters do).
const geo = (cc: string | null, n: number) => !cc ? '' : cc === 'IN'
  ? ` AND (j.country_code = 'IN' OR (j.country_code IS NULL AND j.location ~* $${n}))`
  : ` AND j.country_code = $${n}`;
const geoArg = (cc: string | null) => cc === 'IN' ? INDIA_PLACE_SQL_RE : cc;

/** One bounded query in its own transaction: statement_timeout, and an iterative HNSW scan so the filters do not starve the index. */
async function bounded(sql: string, params: unknown[], vector: boolean): Promise<any[]> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${DB_TIMEOUT_MS}`);
    if (vector) { await client.query('SET LOCAL hnsw.iterative_scan = relaxed_order'); await client.query('SET LOCAL hnsw.ef_search = 100'); }
    const { rows } = await client.query(sql, params);
    await client.query('COMMIT');
    return rows;
  } catch (err) { broken = true; throw err; } finally { client.release(broken); }
}

const byVector = (vec: string, cc: string | null) => bounded(
  `SELECT ${COLS}, 1 - (e.embedding <=> $1::vector) AS similarity FROM jobs j JOIN job_embeddings e ON e.job_id = j.id
   WHERE ${BASE}${geo(cc, 2)} ORDER BY e.embedding <=> $1::vector LIMIT ${POOL}`, cc ? [vec, geoArg(cc)] : [vec], true);
// ponytail: newest-first within the skills match; a popular skill sorts a big match set, bounded by statement_timeout. Rank by overlap if it bites.
const byKeyword = (spellings: string[], cc: string | null) => bounded(
  `SELECT ${COLS}, NULL::float AS similarity FROM jobs j WHERE ${BASE}${geo(cc, 2)} AND j.skills && $1::text[]
   ORDER BY j.created_at DESC LIMIT ${POOL}`, cc ? [spellings, geoArg(cc)] : [spellings], false);

export async function matchPreviewRoutes(app: FastifyInstance) {
  app.post('/v1/match/preview', {
    bodyLimit: 96 * 1024,
    preValidation: [(app as any).authenticate],
    schema: { body: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 80_000 } } } },
  }, async (request, reply) => {
    const ip = getTrustedClientIp(request);
    if (ip && !isPrivateIp(ip)) {
      const key = hashClientIp(ip);
      const tooMany = new SaasError(429, 'rate_limited', 'You have tried this a few times already. Sign in, or try again later.', 3600);
      try {
        if (!(await checkRateLimit(key, 5, 3600, 'match-preview-1h')) || !(await checkRateLimit(key, 20, 86400, 'match-preview-1d'))) throw tooMany;
      } catch (err) { if (err === tooMany) throw err; request.log.warn({ err }, 'Rate limiter unavailable, allowing request'); }
    }
    const text = (request.body as { text: string }).text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (text.length < MIN_TEXT) throw new SaasError(400, 'invalid_input', 'We could not read any text in that file. Try a text-based PDF, a DOCX or a TXT file.');
    const t0 = performance.now();
    const found = extractSkills(text);
    const cc = ipCountry(request) ?? 'IN';

    let mode: 'vector' | 'keyword' = 'keyword';
    let rows: any[] = [];
    try {
      if (await vectorReady()) {
        const { vectors } = await Promise.race([
          embedTexts([`task: search result | query: ${found.length ? `Skills: ${found.slice(0, 15).join(', ')}\n` : ''}Summary: ${text.slice(0, EMBED_CHARS)}`], request.log, {}, 'query'),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('embedding timed out')), EMBED_TIMEOUT_MS)),
        ]);
        const vec = toVector(vectors[0]);
        rows = await byVector(vec, cc);
        if (rows.length < TOP * 2) rows = [...rows, ...(await byVector(vec, null))];
        if (rows.length) mode = 'vector';
      }
    } catch (err) {
      request.log.warn({ err: (err as Error).message }, 'Preview embedding path failed; using skills');
      rows = [];
    }
    if (!rows.length && found.length) {
      try { rows = await byKeyword(skillSpellings(found.slice(0, 15)), cc); } catch (err) { request.log.warn({ err: (err as Error).message }, 'Preview keyword path failed'); }
    }

    const scored = [...new Map(rows.map((r) => [r.id, r])).values()].map((r) => {
      const m = matchScore({ skills: found }, { title: r.title, skills: r.skills ?? [], yoe_min: r.yoe_min, yoe_max: r.yoe_max, seniority: r.seniority }, r.similarity == null ? null : Number(r.similarity));
      return { r, m, similarity: r.similarity == null ? null : Number(r.similarity), company: r.company, title: r.title };
    }).sort((a, b) => b.m.match - a.m.match || (b.similarity ?? 0) - (a.similarity ?? 0));
    const matches = diversify(scored, TOP, PER_COMPANY).map(({ r, m }) => ({
      id: r.id, title: r.title, company: r.company, location: r.location, workplace_type: r.workplace_type, country_code: r.country_code,
      url: r.url, posted_at: r.posted_at, match: m.match, match_label: m.match_label, skills_have: m.skills_have.slice(0, 4),
    }));
    request.log.info({ chars: text.length, skills: found.length, mode, results: matches.length, ms: Math.round(performance.now() - t0) }, 'Resume preview');
    reply.header('Cache-Control', 'no-store');
    return { mode, skills: found.slice(0, 8).map(titleCase), matches };
  });
}
