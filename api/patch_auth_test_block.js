const fs = require('fs');
let code = fs.readFileSync('test/api.test.ts', 'utf8');

const target = `  it('does not treat Indiana as India', async () => {`;
const newTest = `  it('rejects API requests that lack a valid Turnstile JWT session', async () => {
    // Explicitly wipe the authorization header for this request
    const response = await app.inject({ 
      method: 'GET', 
      url: '/v1/jobs',
      headers: { authorization: '' } 
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toContain('Unauthorized');
  });

  it('does not treat Indiana as India', async () => {`;

code = code.replace(target, newTest);
fs.writeFileSync('test/api.test.ts', code);
