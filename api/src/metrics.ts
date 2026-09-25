import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import client from 'prom-client';

export const register = new client.Registry();

// Enable default Node.js runtime metrics (CPU, heap memory, event loop lag, etc.)
client.collectDefaultMetrics({
  register,
  prefix: 'career_agent_',
});

// HTTP Request Count Counter
export const httpRequestCounter = new client.Counter({
  name: 'career_agent_http_requests_total',
  help: 'Total count of HTTP requests handled by CareerAgent API',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

// HTTP Request Duration Histogram
export const httpRequestDuration = new client.Histogram({
  name: 'career_agent_http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

// Rate Limited Requests Counter
export const rateLimitCounter = new client.Counter({
  name: 'career_agent_rate_limited_requests_total',
  help: 'Total count of 429 rate-limited requests',
  labelNames: ['route'],
  registers: [register],
});

/**
 * Register metrics hooks and /metrics endpoint on Fastify instance
 */
export function setupMetrics(app: FastifyInstance): void {
  // Track start time on request
  app.addHook('onRequest', async (request: FastifyRequest) => {
    (request as any).startTime = process.hrtime();
  });

  // Record metrics on response
  app.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    // Avoid tracking /metrics endpoint itself in Prometheus metrics
    if (request.url === '/metrics') return;

    const route = request.routeOptions?.url || request.url.split('?')[0] || 'unknown';
    const method = request.method;
    const statusCode = reply.statusCode.toString();

    httpRequestCounter.inc({ method, route, status_code: statusCode });

    if (statusCode === '429') {
      rateLimitCounter.inc({ route });
    }

    const startTime = (request as any).startTime;
    if (startTime) {
      const diff = process.hrtime(startTime);
      const durationInSeconds = diff[0] + diff[1] / 1e9;
      httpRequestDuration.observe({ method, route, status_code: statusCode }, durationInSeconds);
    }
  });

  // Expose Prometheus scraping endpoint (restricted to internal network)
  app.get('/metrics', async (request: FastifyRequest, reply: FastifyReply) => {
    // Block external access coming through Cloudflare tunnel
    if (request.headers['cf-connecting-ip']) {
      return reply.status(404).send({ error: 'Not found' });
    }
    reply.header('Content-Type', register.contentType);
    return reply.send(await register.metrics());
  });
}
