import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { isValidUuid } from '../app';
import { randomToken, requireUser, SaasError, sha256 } from './session';

/**
 * Per-user credentials, only the sha256 is stored:
 *   - node tokens: a self-hosted install sends one as `x-node-token` instead of a Turnstile reader JWT (accepted
 *     wherever NODE_API_KEY is, see `authenticate` in src/app.ts);
 *   - MCP tokens: an AI assistant sends one as `Authorization: Bearer cam_...` to POST /v1/mcp/account (src/saas/mcp.ts).
 * Different kinds on purpose: an MCP token writes to the pipeline, a node token only reads the index, and neither
 * works as the other (prefix and kind are both checked). Any plan may create them.
 */
const MAX_TOKENS = 20;
const KINDS = [
  { path: '/v1/account/node-tokens', kind: 'node', prefix: 'cant_', noun: 'node tokens' },
  { path: '/v1/account/mcp-tokens', kind: 'mcp', prefix: 'cam_', noun: 'assistant tokens' },
];

/** The owner of a live token, bumping last_used_at at most every five minutes. */
async function tokenOwner(token: unknown, { prefix, kind }: (typeof KINDS)[number]): Promise<string | null> {
  if (typeof token !== 'string' || !token.startsWith(prefix) || token.length > 200) return null;
  const { rows } = await pool.query(
    `SELECT t.id, t.user_id, t.last_used_at IS NULL OR t.last_used_at < now() - INTERVAL '5 minutes' AS stale
     FROM node_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.kind = $2 AND u.deleted_at IS NULL`,
    [sha256(token), kind]
  );
  if (!rows[0]) return null;
  if (rows[0].stale) await pool.query('UPDATE node_tokens SET last_used_at = now() WHERE id = $1', [rows[0].id]);
  return rows[0].user_id;
}

/** True for a live node token. */
export const verifyNodeToken = async (token: unknown): Promise<boolean> => (await tokenOwner(token, KINDS[0])) !== null;
/** The user a live MCP token belongs to, or null. */
export const mcpTokenUser = (token: unknown): Promise<string | null> => tokenOwner(token, KINDS[1]);

export async function nodeTokenRoutes(app: FastifyInstance) {
  for (const { path, kind, prefix, noun } of KINDS) {
    app.post(path, async (request) => {
      const user = await requireUser(request);
      const label = (request.body as any)?.label;
      if (label !== undefined && label !== null && (typeof label !== 'string' || label.length > 100)) {
        throw new SaasError(400, 'invalid_input', 'The label must be text of at most 100 characters.');
      }
      const token = prefix + randomToken();
      // A soft cap against table spam: two concurrent creates can both pass at 19.
      const { rows } = await pool.query(
        `INSERT INTO node_tokens (user_id, token_hash, label, kind)
         SELECT $1, $2, $3, $4 WHERE (SELECT COUNT(*) FROM node_tokens WHERE user_id = $1 AND kind = $4) < ${MAX_TOKENS}
         RETURNING id`,
        [user.id, sha256(token), label?.trim() || null, kind]
      );
      if (!rows[0]) throw new SaasError(409, 'conflict', `You can have at most ${MAX_TOKENS} ${noun}. Revoke one first.`);
      return { id: rows[0].id, token };
    });

    app.get(path, async (request, reply) => {
      const user = await requireUser(request);
      const { rows } = await pool.query(
        'SELECT id, label, created_at, last_used_at FROM node_tokens WHERE user_id = $1 AND kind = $2 ORDER BY created_at DESC',
        [user.id, kind]
      );
      reply.header('Cache-Control', 'no-store');
      return { tokens: rows };
    });

    app.delete(`${path}/:id`, async (request, reply) => {
      const user = await requireUser(request);
      const { id } = request.params as { id: string };
      const { rowCount } = isValidUuid(id)
        ? await pool.query('DELETE FROM node_tokens WHERE id = $1 AND user_id = $2 AND kind = $3', [id, user.id, kind])
        : { rowCount: 0 };
      if (!rowCount) throw new SaasError(404, 'not_found', 'That token does not exist.');
      return reply.status(204).send();
    });
  }
}
