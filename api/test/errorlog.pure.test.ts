import { describe, expect, it, vi } from 'vitest';

const mockPool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));

describe('error_log redaction', async () => {
  const { redactBody, scrubSecrets, keepsBody, redactText, MAX_BODY } = await import('../src/errorLog');

  it('blanks secret-keyed JSON fields, keeps the rest', () => {
    const out = redactBody({ authorization: 'Bearer abc.def', cookie: 'sid=1', token: 't', password: 'p', api_key: 'k', apiKey: 'k2', city: 'Pune' })!;
    for (const leaked of ['abc.def', 'sid=1', '"t"', '"p"', '"k"', 'k2']) expect(out).not.toContain(leaked);
    expect(out).toContain('Pune');
    expect(JSON.parse(out).password).toBe('[redacted]');
  });
  it('redacts nested secrets and secrets inside plain text', () => {
    expect(redactBody({ a: { b: { refresh_token: 'zzz' } } })).not.toContain('zzz');
    expect(scrubSecrets('Authorization: Bearer abc123 and password=hunter2 x-api-key: sk_live_9')).not.toMatch(/abc123|hunter2|sk_live_9/);
    expect(scrubSecrets('postgres://user:pw@host/db')).not.toContain('pw@');
    expect(scrubSecrets('mail kotesh@example.com')).toContain('[email]');
  });
  it('parses a JSON string body before redacting', () => {
    expect(redactBody(JSON.stringify({ token: 'abc', n: 1 }))).not.toContain('abc');
  });
  it('caps size and drops empty bodies', () => {
    expect(Buffer.byteLength(redactBody({ x: 'a'.repeat(100_000) })!)).toBeLessThanOrEqual(MAX_BODY);
    expect(Buffer.byteLength(redactBody(Array.from({ length: 50 }, (_, i) => ({ [`k${i}`]: 'v'.repeat(190) })))!)).toBeLessThanOrEqual(MAX_BODY);
    expect(redactBody(undefined)).toBeNull();
    expect(redactBody({})).toBeNull();
    expect(redactText('x'.repeat(9000), 100)!.length).toBeLessThanOrEqual(100);
  });
  it('never stores a body for routes that carry resumes, prompts, credentials or payments', () => {
    for (const u of ['/v1/ai/evaluate', '/v1/resume/import', '/v1/profile', '/v1/billing/checkout', '/v1/auth/verify?x=1', '/v1/sync']) expect(keepsBody(u)).toBe(false);
    expect(keepsBody('/v1/jobs/search')).toBe(true);
  });
});
