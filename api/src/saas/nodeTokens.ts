import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { isValidUuid } from '../app';
import { randomToken, requireUser, SaasError, sha256 } from './session';

/**
 * Node tokens: per-user credentials a self-hosted install sends as
 * `x-node-token` instead of a Turnstile reader JWT (accepted wherever
 * NODE_API_KEY is, see `authenticate` in src/app.ts). Any plan may create
 * them; only the sha256 is stored.
 */
const MAX_TOKENS = 20;
const TOKEN_PREFIX = 'cant_';

/** True for a live token, bumping last_used_at at most every five minutes. */
export async function verifyNodeToken(token: unknown): Promise<boolean> {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return false;
  const hash = sha256(token);
  const { rows } = await pool.query(
    `SELECT t.id, t.last_used_at IS NULL OR t.last_used_at < now() - INTERVAL '5 minutes' AS stale
     FROM node_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND u.deleted_at IS NULL`,
    [hash]
  );
  if (!rows[0]) return false;
  if (rows[0].stale) await pool.query('UPDATE node_tokens SET last_used_at = now() WHERE id = $1', [rows[0].id]);
  return true;
}

export async function nodeTokenRoutes(app: FastifyInstance) {
  app.post('/v1/account/node-tokens', async (request) => {
    const user = await requireUser(request);
    const label = (request.body as any)?.label;
    if (label !== undefined && label !== null && (typeof label !== 'string' || label.length > 100)) {
      throw new SaasError(400, 'invalid_input', 'The label must be text of at most 100 characters.');
    }
    const token = TOKEN_PREFIX + randomToken();
    // A soft cap against table spam: two concurrent creates can both pass at 19.
    const { rows } = await pool.query(
      `INSERT INTO node_tokens (user_id, token_hash, label)
       SELECT $1, $2, $3 WHERE (SELECT COUNT(*) FROM node_tokens WHERE user_id = $1) < ${MAX_TOKENS}
       RETURNING id`,
      [user.id, sha256(token), label?.trim() || null]
    );
    if (!rows[0]) throw new SaasError(409, 'conflict', `You can have at most ${MAX_TOKENS} node tokens. Revoke one first.`);
    return { id: rows[0].id, token };
  });

  app.get('/v1/account/node-tokens', async (request, reply) => {
    const user = await requireUser(request);
    const { rows } = await pool.query(
      'SELECT id, label, created_at, last_used_at FROM node_tokens WHERE user_id = $1 ORDER BY created_at DESC',
      [user.id]
    );
    reply.header('Cache-Control', 'no-store');
    return { tokens: rows };
  });

  app.delete('/v1/account/node-tokens/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    const { rowCount } = isValidUuid(id)
      ? await pool.query('DELETE FROM node_tokens WHERE id = $1 AND user_id = $2', [id, user.id])
      : { rowCount: 0 };
    if (!rowCount) throw new SaasError(404, 'not_found', 'That token does not exist.');
    return reply.status(204).send();
  });
}
