import { beforeAll, describe, expect, it } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';
import { flushEvents } from '../src/events';

// The hosted receiver of self-host heartbeats (SELFHOST unset here): schema-checked, rate-limited, no PII kept.
const ID = '4f0c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';
const body = { install_id: ID, version: '0.1.0', ai_kind: 'openai_compat', boards_selected: 12, jobs_active: 3400, runs_7d: 14 };
const post = (payload: object, ip = '203.0.113.7') =>
  app.inject({ method: 'POST', url: '/v1/telemetry/selfhost', headers: { 'content-type': 'application/json', 'x-trusted-client-ip': ip, 'cf-ipcountry': 'IN', 'cf-ipcity': 'Pune' }, payload: JSON.stringify(payload) });

beforeAll(async () => { await app.ready(); });

describe('POST /v1/telemetry/selfhost', () => {
  it('stores one product_events row: the six fields, install id as visitor id, no location or extra fields', async () => {
    expect((await post({ ...body, email: 'a@b.c', resume: 'x' })).statusCode).toBe(204);
    await flushEvents();
    const { rows } = await pool.query(`SELECT user_id, props, visitor_id, country, city FROM product_events WHERE name = 'selfhost_heartbeat'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      user_id: null, visitor_id: ID, country: null, city: null,
      props: { version: '0.1.0', ai_kind: 'openai_compat', boards_selected: 12, jobs_active: 3400, runs_7d: 14 },
    });
  });

  it('rejects a missing field, a non-uuid id, an unknown ai kind or a negative count', async () => {
    const { runs_7d: _, ...missing } = body;
    for (const bad of [missing, { ...body, install_id: 'not-a-uuid' }, { ...body, ai_kind: 'gpt' }, { ...body, jobs_active: -1 }, { ...body, version: 'a b' }])
      expect((await post(bad, '203.0.113.8')).statusCode).toBe(400);
  });

  it('is rate-limited per client address', async () => {
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await post(body, '203.0.113.9')).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 204)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});
