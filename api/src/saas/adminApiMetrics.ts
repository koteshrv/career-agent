import type { FastifyInstance } from 'fastify';
import { snapshot } from '../apiMetrics';
import { requireAdmin } from './admin';

/** GET /v1/admin/api-metrics?window=15|60|1440: per-route count, 4xx/5xx and p50/p95 from src/apiMetrics.ts. */
export async function adminApiMetricsRoutes(app: FastifyInstance) {
  app.get('/v1/admin/api-metrics', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    const w = Number((request.query as { window?: string }).window);
    return snapshot([15, 60, 1440].includes(w) ? w : 60);
  });
}
