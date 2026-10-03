const fs = require('fs');
let code = fs.readFileSync('src/app.ts', 'utf8');

const authString = "preValidation: [(app as any).authenticate]";
const authConfig = ", preValidation: [(app as any).authenticate]";

// Routes without config currently
const plainRoutes = [
  "app.post('/v1/jobs', async (request, reply) => {",
  "app.post('/v1/jobs/check', async (request, reply) => {",
  "app.get('/v1/companies', async (request, reply) => {",
  "app.get('/v1/countries', async (request, reply) => {"
];

for (const r of plainRoutes) {
  const newR = r.replace(", async (request, reply)", `, { ${authString} }, async (request, reply)`);
  code = code.replace(r, newR);
}

// Routes with config currently
const configRoutes = [
  "app.post('/v1/jobs/report', { config: { budget: BUDGETS.report } }, async (request, reply) => {",
  "app.post('/v1/telemetry/heartbeat', { config: { budget: BUDGETS.heartbeat } }, async (request, reply) => {",
  "app.post('/v1/telemetry/funnel', { config: { budget: BUDGETS.funnel } }, async (request, reply) => {"
];

for (const r of configRoutes) {
  const newR = r.replace("} }, async (request, reply)", `}${authConfig} }, async (request, reply)`);
  code = code.replace(r, newR);
}

fs.writeFileSync('src/app.ts', code);
