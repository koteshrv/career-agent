const fs = require('fs');
let code = fs.readFileSync('test/api.test.ts', 'utf8');

const target = `beforeAll(async () => {
  await app.ready();
});`;

const replacement = `let testJwt: string;

beforeAll(async () => {
  await app.ready();
  // Generate a valid JWT for the test suite
  testJwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
  
  // Automatically attach it to every simulated request in the test suite
  // so we actually exercise the auth middleware instead of bypassing it
  app.addHook('onRequest', async (request, reply) => {
    if (!request.headers.authorization) {
      request.headers.authorization = \`Bearer \${testJwt}\`;
    }
  });
});`;

code = code.replace(target, replacement);
fs.writeFileSync('test/api.test.ts', code);
