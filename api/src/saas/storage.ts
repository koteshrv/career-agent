import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { isValidUuid } from '../app';
import { checkRateLimit } from '../redis';
import { accountFor } from './credits';
import { getProfile } from './profile';
import { mintToken, requireUser, requireUserOrExtension, SaasError, verifyToken } from './session';
import { latexProblem, latexToText } from './latex';
import { normalizeResume, resumeSchema } from './resume';
import { getDetails, listAnswers, listDrafts, listPipeline } from './sync';

/**
 * Stored resumes and generated documents: PDFs encrypted with AES-256-GCM (FILE_ENC_KEY) and kept in S3-compatible
 * storage (Cloudflare R2) or, without S3_* settings, on local disk under STORAGE_DIR. Each object is
 * iv (12 bytes) | tag (16) | ciphertext, with the storage key as associated data, so an object copied under another
 * key does not decrypt. Postgres holds the metadata (resumes, documents; migration 0017).
 *
 * Env, read at call time: S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION (default auto),
 * Requests are always path-style (endpoint/bucket/key) over whatever scheme S3_ENDPOINT has, so MinIO works with
 * S3_ENDPOINT=http://host:9000 and S3_REGION=us-east-1; S3_FORCE_PATH_STYLE is not needed. Turning S3 on does not move
 * existing local files: scripts/migrate-storage-to-s3.ts uploads them.
 * STORAGE_DIR (default ./.data/storage), FILE_ENC_KEY (base64 of 32 bytes; required in production),
 * RESUME_LIMIT_PAID (10, every plan), RESUME_MAX_BYTES (2 MiB), DOCS_KEEP_FREE (5), DOCS_KEEP_PAID (30),
 * DOCS_TTL_DAYS (90).
 */
const env = (name: string, fallback = '') => process.env[name] || fallback;
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
// Pro keeps more generated documents than Free.
const isPaid = async (userId: string) => (await accountFor(userId)).plan === 'pro';
// Same for every plan: usage is limited by credits, not resume count.
const resumeLimitFor = async (_userId: string) => envInt('RESUME_LIMIT_PAID', 10);
const docsKeep = (paid: boolean) => (paid ? envInt('DOCS_KEEP_PAID', 30) : envInt('DOCS_KEEP_FREE', 5));
const maxBytes = () => envInt('RESUME_MAX_BYTES', 2 * 1024 * 1024);
const docsTtlDays = () => envInt('DOCS_TTL_DAYS', 90);
const FILE_TOKEN_SECS = 300;
const TEXT_CHARS = 200_000;

// ---------------------------------------------------------------- encryption

function fileKey(): Buffer {
  const raw = env('FILE_ENC_KEY');
  if (!raw) {
    if (config.isProduction) throw new Error('FILE_ENC_KEY is not set');
    return createHash('sha256').update('career-agent-dev-only-file-key').digest();
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('FILE_ENC_KEY must be 32 bytes, base64-encoded');
  return key;
}

export function encrypt(plain: Buffer, storageKey: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', fileKey(), iv).setAAD(Buffer.from(storageKey));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decrypt(blob: Buffer, storageKey: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', fileKey(), blob.subarray(0, 12)).setAAD(Buffer.from(storageKey));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

/** JSON to an encrypted blob and back (account sync, src/saas/sync.ts); `aad` binds the blob to its row. */
export const sealJson = (value: unknown, aad: string) => encrypt(Buffer.from(JSON.stringify(value)), aad);
export const openJson = <T>(blob: Buffer, aad: string): T => JSON.parse(decrypt(blob, aad).toString('utf-8'));
/** An HMAC of a client key that can hold free text (a question, a company), so the plain column does not. */
export const keyHash = (s: string) => createHmac('sha256', fileKey()).update(`key:${s}`).digest('hex');

// ---------------------------------------------------------------- object store

const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s).digest();
const hexSha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/**
 * AWS Signature V4 headers for one S3 request (no query string). `url.pathname` must already be URI-encoded; the
 * keys used here are [a-z0-9/-] only.
 */
export function signV4(o: {
  method: string; url: URL; region: string; accessKeyId: string; secretAccessKey: string;
  payloadHash: string; headers?: Record<string, string>; now?: Date;
}): Record<string, string> {
  const amzDate = (o.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: o.url.host, 'x-amz-content-sha256': o.payloadHash, 'x-amz-date': amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonical = [o.method, o.url.pathname, '', names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), o.payloadHash].join('\n');
  const scope = `${date}/${o.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hexSha(canonical)].join('\n');
  const key = ['s3', 'aws4_request'].reduce((k, part) => hmac(k, part), hmac(hmac(`AWS4${o.secretAccessKey}`, date), o.region));
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

interface Store { put(key: string, body: Buffer): Promise<void>; get(key: string): Promise<Buffer>; del(key: string): Promise<void> }

async function s3(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer): Promise<Response> {
  const url = new URL(`${env('S3_ENDPOINT').replace(/\/+$/, '')}/${env('S3_BUCKET')}/${key}`);
  const { host: _host, ...headers } = signV4({
    method, url, region: env('S3_REGION', 'auto'),
    accessKeyId: env('S3_ACCESS_KEY_ID'), secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
    payloadHash: hexSha(body ?? ''),
  });
  // Status only: the provider's body never reaches the logs.
  const res = await fetch(url, { method, headers, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(20_000) });
  if (!res.ok && !(method === 'DELETE' && res.status === 404)) throw new Error(`object store ${method} responded ${res.status}`);
  return res;
}

const s3Store: Store = {
  put: async (key, body) => void (await s3('PUT', key, body)),
  get: async (key) => Buffer.from(await (await s3('GET', key)).arrayBuffer()),
  del: async (key) => void (await s3('DELETE', key)),
};

const diskPath = (key: string) => path.join(path.resolve(env('STORAGE_DIR', path.join('.data', 'storage'))), ...key.split('/'));
const diskStore: Store = {
  async put(key, body) {
    await mkdir(path.dirname(diskPath(key)), { recursive: true });
    await writeFile(diskPath(key), body);
  },
  get: (key) => readFile(diskPath(key)),
  del: (key) => rm(diskPath(key), { force: true }),
};

export const store = (): Store => (env('S3_ENDPOINT') && env('S3_BUCKET') ? s3Store : diskStore);

/** Encrypts and stores a new object; returns its key. */
async function putFile(prefix: 'resumes' | 'documents', userId: string, id: string, pdf: Buffer): Promise<string> {
  const key = `${prefix}/${userId}/${id}`;
  await store().put(key, encrypt(pdf, key));
  return key;
}

const readFileDecrypted = async (key: string) => decrypt(await store().get(key), key);

/** Deletes objects, logging (not throwing on) any the store refuses: the rows are gone either way. */
async function deleteObjects(keys: string[], log: FastifyBaseLogger): Promise<void> {
  const results = await Promise.allSettled(keys.map((k) => store().del(k)));
  results.forEach((r, i) => {
    if (r.status === 'rejected') log.error({ key: keys[i], err: String(r.reason?.message ?? r.reason) }, 'Stored file not deleted');
  });
}

/** Account deletion: every stored object of the user. Rows go with the user (ON DELETE CASCADE). */
export async function deleteUserFiles(userId: string, log: FastifyBaseLogger): Promise<void> {
  const { rows } = await pool.query(
    'SELECT storage_key FROM resumes WHERE user_id = $1 UNION ALL SELECT storage_key FROM documents WHERE user_id = $1',
    [userId]
  );
  await deleteObjects(rows.map((r) => r.storage_key), log);
}

// ---------------------------------------------------------------- uploads

const isPdf = (b: Buffer) => b.subarray(0, 5).toString('latin1') === '%PDF-';
const PDF_TYPES = new Set(['', 'application/pdf', 'application/x-pdf', 'application/octet-stream']);

/** The filename as shown and sent back in content-disposition: no path, no control characters. */
function cleanFilename(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200);
  return base || fallback;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEX = 'application/x-tex';

/**
 * What a base resume upload is: a PDF (magic bytes), a .docx (a zip), or text (.txt, .md, or .tex, which must pass the
 * LaTeX check). Null when it is none of them; a file named or typed as a PDF must really be one.
 */
function resumeType(file: Buffer, filename: string, mime: string): string | null {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (isPdf(file)) return PDF_TYPES.has(mime) ? 'application/pdf' : null;
  if (ext === 'pdf' || mime.includes('pdf')) return null;
  if (ext === 'docx') return file.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004' ? DOCX : null;
  if (!['txt', 'md', 'tex'].includes(ext) || file.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return null;
  }
  return ext === 'tex' ? TEX : ext === 'md' ? 'text/markdown' : 'text/plain';
}

/** Multipart parsed by the platform's own FormData (undici), from the buffered body. `anyResume`: see resumeType. */
async function readUpload(request: FastifyRequest, fallbackName: string, anyResume = false) {
  let form: FormData;
  try {
    form = await new Request('http://upload.local/', {
      method: 'POST', headers: { 'content-type': String(request.headers['content-type']) }, body: new Uint8Array(request.body as Buffer),
    }).formData();
  } catch {
    throw new SaasError(400, 'invalid_input', 'The upload is not valid multipart form data.');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') throw new SaasError(400, 'invalid_input', 'Attach the PDF as the `file` field.');
  if (file.size > maxBytes()) throw new SaasError(413, 'file_too_large', `Files can be at most ${Math.floor(maxBytes() / 1024)} KB.`);
  const pdf = Buffer.from(await file.arrayBuffer());
  const filename = cleanFilename(file.name, fallbackName);
  const contentType = anyResume ? resumeType(pdf, filename, file.type.toLowerCase()) : PDF_TYPES.has(file.type.toLowerCase()) && isPdf(pdf) ? 'application/pdf' : null;
  if (!contentType) {
    throw new SaasError(415, 'not_pdf', anyResume ? 'Upload a PDF, a Word file (.docx), plain text (.txt, .md) or LaTeX (.tex).' : 'Only PDF files can be uploaded.');
  }
  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v.replace(/\0/g, '').toWellFormed() : undefined;
  };
  return { pdf, filename, contentType, field };
}

function sendPdf(reply: FastifyReply, pdf: Buffer, filename: string, contentType = 'application/pdf') {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_');
  reply
    .header('Content-Type', contentType)
    .header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
    .header('Cache-Control', 'private, no-store');
  return reply.send(pdf);
}

const notFound = (what: string) => new SaasError(404, 'not_found', `That ${what} does not exist.`);
const RESUME_COLUMNS = 'id, name, filename, content_type, size, is_primary, (data IS NOT NULL) AS has_data, created_at';
const DOCUMENT_COLUMNS = `id, kind, filename, size, job_id, resume_id, created_at`;
/** A resume's name when none is given: the filename without its extension. */
const nameOf = (filename: string) => filename.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 80) || 'Resume';
const DOC_KINDS = ['tailored_resume', 'cover_letter', 'other'];

/** Deletes a user's documents beyond the newest `keep`, rows and objects. */
async function trimDocuments(userId: string, keep: number, log: FastifyBaseLogger): Promise<number> {
  const { rows } = await pool.query(
    `DELETE FROM documents WHERE id IN (
       SELECT id FROM documents WHERE user_id = $1 ORDER BY created_at DESC, id DESC OFFSET $2
     ) RETURNING storage_key`,
    [userId, keep]
  );
  await deleteObjects(rows.map((r) => r.storage_key), log);
  return rows.length;
}

/**
 * Run by the match cron: documents past DOCS_TTL_DAYS, and anyone over their plan's DOCS_KEEP_* (a Pro user who
 * dropped to Free keeps the newest DOCS_KEEP_FREE).
 */
export async function pruneDocuments(log: FastifyBaseLogger): Promise<number> {
  const { rows: expired } = await pool.query(
    `DELETE FROM documents WHERE created_at < now() - make_interval(days => $1) RETURNING storage_key`, [docsTtlDays()]
  );
  await deleteObjects(expired.map((r) => r.storage_key), log);
  let pruned = expired.length;
  const { rows: over } = await pool.query(
    'SELECT user_id FROM documents GROUP BY user_id HAVING COUNT(*) > $1', [Math.min(docsKeep(false), docsKeep(true))]
  );
  for (const { user_id } of over) pruned += await trimDocuments(user_id, docsKeep(await isPaid(user_id)), log);
  if (pruned) log.info({ pruned }, 'Old documents pruned');
  return pruned;
}

/**
 * A base resume for tailoring: its columns, its structured `data` (or null), and for a .tex its source. Null when it
 * is not the user's.
 */
export async function getBaseResume(userId: string, id: string) {
  const { rows: [row] } = await pool.query(`SELECT ${RESUME_COLUMNS}, data, text, storage_key FROM resumes WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!row) return null;
  const { storage_key, ...resume } = row;
  return { ...resume, tex: resume.content_type === TEX ? (await readFileDecrypted(storage_key)).toString('utf8') : null };
}

/**
 * The text of a PDF, read on the server with poppler's pdftotext (apk poppler-utils in the Dockerfile; PDFTOTEXT_BIN
 * overrides the path). '' when it has no text layer (a scan) or the tool is missing: the caller says so plainly.
 */
export async function pdfToText(pdf: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdftext-'));
  try {
    await writeFile(path.join(dir, 'in.pdf'), pdf);
    return await new Promise<string>((resolve) =>
      execFile(env('PDFTOTEXT_BIN', 'pdftotext'), ['-enc', 'UTF-8', '-l', '10', path.join(dir, 'in.pdf'), '-'],
        { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH ?? '' } },
        (err, stdout) => resolve(err ? '' : String(stdout).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, TEXT_CHARS))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The readable text of a stored resume: what the upload saved, else (a PDF uploaded without text, or an older row) read
 * from the file now and saved. '' when there is none to read. Null when the resume is not the user's.
 */
export async function resumeSourceText(userId: string, id: string): Promise<string | null> {
  const { rows: [row] } = await pool.query('SELECT text, content_type, storage_key FROM resumes WHERE id = $1 AND user_id = $2', [id, userId]);
  if (!row) return null;
  if (row.text?.trim().length >= 50) return row.text;
  if (row.content_type !== 'application/pdf') return row.text ?? '';
  const text = await pdfToText(await readFileDecrypted(row.storage_key));
  if (text) await pool.query('UPDATE resumes SET text = $3 WHERE id = $1 AND user_id = $2', [id, userId, text]);
  return text;
}

// ---------------------------------------------------------------- routes

export async function storageRoutes(app: FastifyInstance) {
  // Uploads arrive as multipart, buffered up to the route's bodyLimit and parsed in readUpload.
  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  const uploadLimit = () => maxBytes() + 1024 * 1024; // the file plus the extracted text and multipart framing

  app.post('/v1/resumes', { bodyLimit: uploadLimit() }, async (request, reply) => {
    const user = await requireUser(request);
    const { pdf, filename, contentType, field } = await readUpload(request, 'resume.pdf', true);
    let text = field('text')?.slice(0, TEXT_CHARS) || null;
    if (contentType === TEX) {
      const problem = latexProblem(pdf.toString('utf8'));
      if (problem) throw new SaasError(400, 'invalid_latex', problem);
      text = latexToText(pdf.toString('utf8')).slice(0, TEXT_CHARS);
    } else if (contentType.startsWith('text/')) text = pdf.toString('utf8').slice(0, TEXT_CHARS);
    else if (contentType === 'application/pdf' && (text?.trim().length ?? 0) < 50) text = (await pdfToText(pdf)) || text;
    const name = field('name')?.trim().slice(0, 80) || nameOf(filename);
    const limit = await resumeLimitFor(user.id);
    const id = randomUUID();
    const key = await putFile('resumes', user.id, id, pdf);
    // A soft cap like node tokens': two concurrent uploads can both pass at limit - 1.
    const { rows } = await pool.query(
      `INSERT INTO resumes (id, user_id, filename, content_type, size, sha256, storage_key, text, name)
       SELECT $1, $2, $3, $9, $4, $5, $6, $7, $10 WHERE (SELECT COUNT(*) FROM resumes WHERE user_id = $2) < $8
       RETURNING id`,
      [id, user.id, filename, pdf.length, hexSha(pdf), key, text, limit, contentType, name]
    );
    if (!rows[0]) {
      await deleteObjects([key], request.log);
      return reply.code(409).send({
        error: limit === 1 ? 'You can store one resume. Delete it first, or upgrade to store more.' : `You can store at most ${limit} resumes. Delete one first.`,
        code: 'resume_limit', limit,
      });
    }
    // The first resume becomes the primary; a concurrent upload that lost the race stays secondary.
    await pool.query(
      'UPDATE resumes SET is_primary = TRUE WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM resumes WHERE user_id = $2 AND is_primary)',
      [id, user.id]
    ).catch((err) => { if (err?.code !== '23505') throw err; });
    const { rows: [resume] } = await pool.query(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE id = $1`, [id]);
    return { resume };
  });

  app.get('/v1/resumes', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { rows } = await pool.query(
      `SELECT ${RESUME_COLUMNS} FROM resumes WHERE user_id = $1 ORDER BY is_primary DESC, created_at DESC`, [user.id]
    );
    reply.header('Cache-Control', 'no-store');
    return { resumes: rows };
  });

  // A link that works for FILE_TOKEN_SECS without a cookie or header, e.g. for the extension to fetch the PDF into an
  // application form's file input.
  app.post('/v1/resumes/:id/file-token', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { id } = request.params as { id: string };
    const { rowCount } = isValidUuid(id)
      ? await pool.query('SELECT 1 FROM resumes WHERE id = $1 AND user_id = $2', [id, user.id])
      : { rowCount: 0 };
    if (!rowCount) throw notFound('resume');
    const { token, expiresAt } = mintToken(`file:resume:${id.toLowerCase()}`, user.id, FILE_TOKEN_SECS);
    reply.header('Cache-Control', 'no-store');
    return { url: `${config.publicApiUrl}/v1/resumes/${id.toLowerCase()}/file?token=${encodeURIComponent(token)}`, expiresAt };
  });

  app.get('/v1/resumes/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { token } = request.query as { token?: string };
    if (!isValidUuid(id)) throw notFound('resume');
    const userId = token !== undefined ? verifyToken(`file:resume:${id.toLowerCase()}`, token) : (await requireUserOrExtension(request)).id;
    if (!userId) throw new SaasError(401, 'unauthenticated', 'This link has expired. Open it again from CareerAgent.');
    const { rows } = await pool.query('SELECT filename, content_type, storage_key FROM resumes WHERE id = $1 AND user_id = $2', [id, userId]);
    if (!rows[0]) throw notFound('resume');
    return sendPdf(reply, await readFileDecrypted(rows[0].storage_key), rows[0].filename, rows[0].content_type);
  });

  // One base resume with its structured content (`data`, what tailoring edits) and, for LaTeX, its source.
  app.get('/v1/resumes/:id', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { id } = request.params as { id: string };
    const row = isValidUuid(id) ? await getBaseResume(user.id, id) : null;
    if (!row) throw notFound('resume');
    reply.header('Cache-Control', 'no-store');
    return { resume: row };
  });

  // Rename, and set or clear the structured content (the web fills it from an import or from the profile).
  app.patch('/v1/resumes/:id', {
    bodyLimit: 256 * 1024,
    attachValidation: true,
    schema: { body: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, data: { anyOf: [resumeSchema, { type: 'null' }] } } } },
  }, async (request) => {
    const user = await requireUser(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'The name or the resume is not valid.');
    const { id } = request.params as { id: string };
    const body = request.body as { name?: string; data?: object | null };
    const data = body.data === undefined ? undefined : body.data === null ? null : JSON.stringify(normalizeResume(body.data));
    const { rows } = isValidUuid(id)
      ? await pool.query(
        `UPDATE resumes SET name = COALESCE($3, name), data = CASE WHEN $4 THEN $5::jsonb ELSE data END
         WHERE id = $1 AND user_id = $2 RETURNING ${RESUME_COLUMNS}`,
        [id, user.id, body.name?.trim() || null, data !== undefined, data ?? null]
      )
      : { rows: [] as any[] };
    if (!rows[0]) throw notFound('resume');
    return { resume: rows[0] };
  });

  app.put('/v1/resumes/:id/primary', async (request) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    const { rowCount } = isValidUuid(id)
      ? await pool.query('SELECT 1 FROM resumes WHERE id = $1 AND user_id = $2', [id, user.id])
      : { rowCount: 0 };
    if (!rowCount) throw notFound('resume');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE resumes SET is_primary = FALSE WHERE user_id = $1 AND is_primary AND id <> $2', [user.id, id]);
      await client.query('UPDATE resumes SET is_primary = TRUE WHERE id = $1', [id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const { rows: [resume] } = await pool.query(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE id = $1`, [id]);
    return { resume };
  });

  app.delete('/v1/resumes/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    const { rows } = isValidUuid(id)
      ? await pool.query('DELETE FROM resumes WHERE id = $1 AND user_id = $2 RETURNING storage_key, is_primary', [id, user.id])
      : { rows: [] as any[] };
    if (!rows[0]) throw notFound('resume');
    await deleteObjects([rows[0].storage_key], request.log);
    if (rows[0].is_primary) {
      await pool.query(
        `UPDATE resumes SET is_primary = TRUE WHERE id = (SELECT id FROM resumes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM resumes WHERE user_id = $1 AND is_primary)`,
        [user.id]
      ).catch((err) => { if (err?.code !== '23505') throw err; });
    }
    return reply.status(204).send();
  });

  // ---------------------------------------------------------------- documents

  // A PDF the client generated (tailored resume, cover letter). Keeps the newest DOCS_KEEP_* per user.
  app.post('/v1/documents', { bodyLimit: uploadLimit() }, async (request) => {
    const user = await requireUser(request);
    const { pdf, filename, field } = await readUpload(request, 'document.pdf');
    const kind = field('kind') || 'other';
    if (!DOC_KINDS.includes(kind)) throw new SaasError(400, 'invalid_input', `kind must be one of ${DOC_KINDS.join(', ')}.`);
    const jobId = field('job_id');
    if (jobId && !isValidUuid(jobId)) throw new SaasError(400, 'invalid_input', 'job_id must be a CareerAgent job id.');
    const resumeId = field('resume_id');
    if (resumeId && !isValidUuid(resumeId)) throw new SaasError(400, 'invalid_input', 'resume_id must be one of your resumes.');
    const id = randomUUID();
    const key = await putFile('documents', user.id, id, pdf);
    const { rows: [document] } = await pool.query(
      `INSERT INTO documents (id, user_id, kind, filename, content_type, size, sha256, storage_key, job_id, resume_id)
       VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, $7, (SELECT id FROM jobs WHERE id = $8::uuid),
               (SELECT id FROM resumes WHERE id = $9::uuid AND user_id = $2))
       RETURNING ${DOCUMENT_COLUMNS}`,
      [id, user.id, kind, filename, pdf.length, hexSha(pdf), key, jobId || null, resumeId || null]
    );
    await trimDocuments(user.id, docsKeep(await isPaid(user.id)), request.log);
    return { document: withExpiry(document) };
  });

  app.get('/v1/documents', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { rows } = await pool.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [user.id]
    );
    reply.header('Cache-Control', 'no-store');
    return { documents: rows.map(withExpiry) };
  });

  app.get('/v1/documents/:id/file', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { id } = request.params as { id: string };
    const { rows } = isValidUuid(id)
      ? await pool.query('SELECT filename, storage_key FROM documents WHERE id = $1 AND user_id = $2', [id, user.id])
      : { rows: [] as any[] };
    if (!rows[0]) throw notFound('document');
    return sendPdf(reply, await readFileDecrypted(rows[0].storage_key), rows[0].filename);
  });

  app.delete('/v1/documents/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    const { rows } = isValidUuid(id)
      ? await pool.query('DELETE FROM documents WHERE id = $1 AND user_id = $2 RETURNING storage_key', [id, user.id])
      : { rows: [] as any[] };
    if (!rows[0]) throw notFound('document');
    await deleteObjects([rows[0].storage_key], request.log);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------------- export

  // Everything stored for the account, files included (base64), as one JSON download.
  app.get('/v1/account/export', async (request, reply) => {
    const user = await requireUser(request);
    if (!(await checkRateLimit(user.id, 5, 3600, 'account-export').catch(() => true))) {
      throw new SaasError(429, 'rate_limited', 'You can export your data five times an hour. Please try again later.', 3600);
    }
    const q = async (sql: string) => (await pool.query(sql, [user.id])).rows;
    const [[account], profile, details, pipeline, drafts, answers, matches, resumes, documents, aiRequests, push, telegram, pageScores] = await Promise.all([
      q('SELECT id, email, name, email_verified, sign_in_method, created_at FROM users WHERE id = $1'),
      getProfile(user.id),
      getDetails(user.id),
      listPipeline(user.id),
      listDrafts(user.id),
      listAnswers(user.id),
      q(`SELECT s.job_id, j.company, j.title, s.score, s.verdict, s.reason, s.matches, s.gaps, s.source, s.scored_at FROM user_job_scores s
         JOIN jobs j ON j.id = s.job_id WHERE s.user_id = $1 ORDER BY s.scored_at DESC`),
      q('SELECT id, name, filename, content_type, size, sha256, is_primary, text, data, storage_key, created_at FROM resumes WHERE user_id = $1 ORDER BY created_at'),
      q('SELECT id, kind, filename, size, sha256, job_id, resume_id, storage_key, created_at FROM documents WHERE user_id = $1 ORDER BY created_at'),
      q('SELECT feature, model, credits, tokens_in, tokens_out, status, created_at FROM ai_requests WHERE user_id = $1 ORDER BY created_at'),
      q('SELECT endpoint, created_at, last_ok_at FROM push_subscriptions WHERE user_id = $1'),
      q('SELECT chat_id::text, username, linked_at FROM telegram_links WHERE user_id = $1'),
      q('SELECT url, title, company, location, description, score, verdict, reason, matches, gaps, scored_at FROM user_page_scores WHERE user_id = $1 ORDER BY scored_at DESC'),
    ]);
    const withData = (rows: any[]) => Promise.all(rows.map(async ({ storage_key, ...row }) => ({
      ...row, data_base64: (await readFileDecrypted(storage_key)).toString('base64'),
    })));
    reply
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="careeragent-export.json"');
    return {
      exported_at: new Date().toISOString(),
      account, profile,
      profile_details: details.details, pipeline, drafts, saved_answers: answers,
      matches,
      page_scores: pageScores,
      resumes: await withData(resumes),
      documents: await withData(documents),
      ai_requests: aiRequests,
      push_subscriptions: push,
      telegram_link: telegram[0] ?? null,
    };
  });
}

const withExpiry = (d: { created_at: Date }) => ({
  ...d, expires_at: new Date(new Date(d.created_at).getTime() + docsTtlDays() * 86_400_000).toISOString(),
});
