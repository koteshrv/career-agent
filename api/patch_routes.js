const fs = require('fs');
let code = fs.readFileSync('src/app.ts', 'utf8');

const authString = "preValidation: [(app as any).authenticate]";

// GET /v1/jobs
code = code.replace("app.get('/v1/jobs', async (request, reply) => {", \`app.get('/v1/jobs', { \${authString} }, async (request, reply) => {\`);

// GET /v1/jobs/:id
code = code.replace("app.get('/v1/jobs/:id', async (request, reply) => {", \`app.get('/v1/jobs/:id', { \${authString} }, async (request, reply) => {\`);

// GET /v1/intelligence/countries
code = code.replace("app.get('/v1/intelligence/countries', async (request, reply) => {", \`app.get('/v1/intelligence/countries', { \${authString} }, async (request, reply) => {\`);

// GET /v1/intelligence/companies
code = code.replace("app.get('/v1/intelligence/companies', async (request, reply) => {", \`app.get('/v1/intelligence/companies', { \${authString} }, async (request, reply) => {\`);

// GET /v1/intelligence/company/:slug
code = code.replace("app.get('/v1/intelligence/company/:slug', async (request, reply) => {", \`app.get('/v1/intelligence/company/:slug', { \${authString} }, async (request, reply) => {\`);

// POST /v1/jobs/report
code = code.replace("app.post('/v1/jobs/report', async (request, reply) => {", \`app.post('/v1/jobs/report', { \${authString} }, async (request, reply) => {\`);

fs.writeFileSync('src/app.ts', code);
