const fs = require('fs');
let code = fs.readFileSync('test/api.test.ts', 'utf8');

const target = `let testJwt: string;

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

const replacement = `let testJwt: string;

// Add the hook BEFORE app boots
app.addHook('onRequest', async (request, reply) => {
  // If a test specifically requests no auth, it passes '' as the header
  if (request.headers.authorization === '') {
    delete request.headers.authorization;
    return;
  }
  if (!request.headers.authorization && testJwt) {
    request.headers.authorization = \`Bearer \${testJwt}\`;
  }
});

beforeAll(async () => {
  await app.ready();
  // Generate a valid JWT for the test suite using the now-loaded jwt plugin
  testJwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
});`;

code = code.replace(target, replacement);
fs.writeFileSync('test/api.test.ts', code);
