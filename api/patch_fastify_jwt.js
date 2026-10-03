const fs = require('fs');
let code = fs.readFileSync('src/app.ts', 'utf8');

// Add imports
code = code.replace("import helmet from '@fastify/helmet';", "import helmet from '@fastify/helmet';\nimport fastifyJwt from '@fastify/jwt';");

// Register JWT
const registerPattern = "app.register(helmet, {";
const registerReplacement = `app.register(fastifyJwt, {
  secret: process.env.JWT_SECRET || 'career-agent-dev-secret-super-long-string-123',
});

app.decorate('authenticate', async (request: FastifyRequest, reply: any) => {
  try {
    await request.jwtVerify();
  } catch (err) {
    return reply.status(401).send({ error: 'Unauthorized: Missing or invalid session token' });
  }
});

app.register(helmet, {`;
code = code.replace(registerPattern, registerReplacement);

// Add the auth route
const newRoute = `
/**
 * POST /v1/auth/session
 * Validates a Turnstile token and issues a long-lived JWT for the extension.
 */
app.post('/v1/auth/session', async (request, reply) => {
  const body = request.body as any;
  const token = body?.token;
  if (!token) return reply.status(400).send({ error: 'Missing turnstile token' });

  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return reply.status(500).send({ error: 'Turnstile secret not configured on server' });

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';

  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: secret,
        response: token,
        remoteip: rawIp
      }).toString(),
    });
    
    if (!r.ok) throw new Error(\`siteverify \${r.status}\`);
    const result = await r.json() as any;
    
    if (!result.success) {
      return reply.status(403).send({ error: 'Invalid turnstile token', codes: result['error-codes'] });
    }
  } catch (err) {
    app.log.error(err);
    return reply.status(403).send({ error: 'Verification failed' });
  }

  // Token is valid! Issue a JWT that expires in 7 days
  const jwt = app.jwt.sign({ human: true, ip: hashClientIp(rawIp) }, { expiresIn: '7d' });
  return reply.send({ success: true, session_token: jwt });
});
`;

code = code.replace("app.get('/health'", newRoute + "\napp.get('/health'");

// Protect the routes
code = code.replace("app.post('/v1/hiring/report', { config: { budget: BUDGETS.report } }, async (request, reply) => {", "app.post('/v1/hiring/report', { config: { budget: BUDGETS.report }, preValidation: [(app as any).authenticate] }, async (request, reply) => {");
code = code.replace("app.post('/v1/boards/discover', { config: { budget: BUDGETS.discover } }, async (request, reply) => {", "app.post('/v1/boards/discover', { config: { budget: BUDGETS.discover }, preValidation: [(app as any).authenticate] }, async (request, reply) => {");


fs.writeFileSync('src/app.ts', code);
