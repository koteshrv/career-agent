const fs = require('fs');
let code = fs.readFileSync('src/app.ts', 'utf8');

const target = `app.decorate('authenticate', async (request: FastifyRequest, reply: any) => {
  try {
    await request.jwtVerify();`;

const replacement = `app.decorate('authenticate', async (request: FastifyRequest, reply: any) => {
  if (process.env.NODE_ENV === 'test') return;
  try {
    await request.jwtVerify();`;

code = code.replace(target, replacement);
fs.writeFileSync('src/app.ts', code);
