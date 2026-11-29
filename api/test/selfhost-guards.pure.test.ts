import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { derivedEnv, hostName, loadSelfhostEnv, rotateToken } from '../src/selfhost/env';
import { blockedInSelfhost, casBearer, dockerGateways, hostAllowed, isLocalPeer, originAllowed, safeEqual } from '../src/selfhost/guards';
import { seal, unseal } from '../src/selfhost/state';
import { heartbeatSchema } from '../src/selfhost/telemetry';

const EXT = 'plkniphjimejobodnkckdjndalimcicp';
const tmp = () => mkdtempSync(path.join(tmpdir(), 'selfhost-'));

describe('host check (DNS rebinding)', () => {
  const allowed = ['localhost', '127.0.0.1'];
  it('allows the listed names on any port, case-insensitively', () => {
    for (const h of ['localhost', 'localhost:8080', 'LocalHost:3000', '127.0.0.1:8080']) expect(hostAllowed(h, allowed)).toBe(true);
  });
  it('refuses other names, empty and malformed hosts', () => {
    for (const h of ['evil.example', 'evil.example:8080', 'localhost.evil.example', '127.0.0.1.nip.io', '', undefined, 'localhost:80:80', '[::1]:8080'])
      expect(hostAllowed(h, allowed)).toBe(false);
    expect(hostAllowed('[::1]:8080', ['[::1]'])).toBe(true);
  });
  it('hostName strips the port only', () => {
    expect(hostName('LOCALHOST:8080')).toBe('localhost');
    expect(hostName('[::1]:80')).toBe('[::1]');
    expect(hostName('a:b:c')).toBe('');
  });
});

describe('token', () => {
  it('constant-time compare: equal only for the exact value, never for an empty secret or non-string', () => {
    expect(safeEqual('cas_abc', 'cas_abc')).toBe(true);
    expect(safeEqual('cas_abd', 'cas_abc')).toBe(false);
    expect(safeEqual('cas_abc ', 'cas_abc')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
    expect(safeEqual(undefined, 'cas_abc')).toBe(false);
    expect(safeEqual(['cas_abc'], 'cas_abc')).toBe(false);
  });
  it('reads only Bearer cas_ headers', () => {
    expect(casBearer('Bearer cas_xyz')).toBe('cas_xyz');
    expect(casBearer('Bearer cae_xyz')).toBeUndefined();
    expect(casBearer('Basic cas_xyz')).toBeUndefined();
    expect(casBearer(undefined)).toBeUndefined();
    expect(casBearer(['Bearer cas_xyz'])).toBeUndefined();
  });
});

describe('origin rule for writes', () => {
  const o = (origin: string | undefined, bearer: boolean, host = 'localhost:8080') => originAllowed({ origin, host, bearer, extensionId: EXT });
  it('cookie: only the page own origin (scheme http/https, same host:port)', () => {
    expect(o('http://localhost:8080', false)).toBe(true);
    expect(o('https://localhost:8080', false)).toBe(true);
    expect(o(undefined, false)).toBe(false);
    expect(o('http://localhost:5173', false)).toBe(false);
    expect(o('http://evil.example', false)).toBe(false);
    expect(o(`chrome-extension://${EXT}`, false)).toBe(false);
    expect(o('null', false)).toBe(false);
    expect(o('http://localhost:8080', false, '')).toBe(false);
  });
  it('bearer: no Origin, or the extension', () => {
    expect(o(undefined, true)).toBe(true);
    expect(o(`chrome-extension://${EXT}`, true)).toBe(true);
    expect(o('chrome-extension://otherextensionidxxxxxxxxxxxxxxxx', true)).toBe(false);
    expect(o('http://evil.example', true)).toBe(false);
    expect(o('http://localhost:8080', true)).toBe(false);
  });
});

describe('routes that do not exist in self-host mode', () => {
  it('blocks sign-up, OAuth, billing, admin, referral, email, the reader token, account delete', () => {
    for (const [m, u] of [
      ['POST', '/v1/auth/email/start'], ['GET', '/v1/auth/oauth/google'], ['POST', '/v1/auth/session'], ['POST', '/v1/auth/extension-token'],
      ['POST', '/v1/billing/checkout'], ['GET', '/v1/pricing'], ['GET', '/v1/admin/users'], ['GET', '/v1/referrals/mine'], ['GET', '/v1/ref/abc'],
      ['POST', '/v1/telegram/link'], ['POST', '/v1/push/subscribe'], ['DELETE', '/v1/account'], ['POST', '/v1/account/node-tokens'],
      ['POST', '/v1/cron/digest'], ['GET', '/v1/email/unsubscribe?t=1'], ['POST', '/v1/telemetry/selfhost'],
    ]) expect(blockedInSelfhost(m, u), `${m} ${u}`).toBe(true);
  });
  it('matches the decoded, normalized path: no bypass by encoding, case, doubled or back slashes', () => {
    for (const [m, u] of [
      ['POST', '/v1/%61uth/extension-token'], ['POST', '/v1/%61uth/extension-token/refresh'], ['GET', '/v1/Admin/users'],
      ['GET', '/V1/ADMIN'], ['POST', '/v1%2fauth/email/start'], ['POST', '/v1%2Fauth%2Fsession'], ['POST', '/v1%5cauth/session'],
      ['POST', '/v1//auth/email/start'], ['POST', '/v1/auth%2fsession'], ['POST', '/v1/%41UTH/session'], ['DELETE', '/v1/%61ccount'],
      ['GET', '/v1/%E0%A4%A'], // does not decode
    ]) expect(blockedInSelfhost(m, u), `${m} ${u}`).toBe(true);
    expect(blockedInSelfhost('GET', '/v1/%61uth/session')).toBe(false); // still the session read
    expect(blockedInSelfhost('GET', '/v1/logos/AT%2FT')).toBe(false); // an encoded slash in a real route stays
  });
  it('keeps the session read, account data, AI, jobs and selfhost routes', () => {
    for (const [m, u] of [
      ['GET', '/v1/auth/session'], ['GET', '/v1/account/export'], ['POST', '/v1/account/import'], ['POST', '/v1/ai/tailor'],
      ['GET', '/v1/jobs?q=x'], ['GET', '/v1/selfhost/status'], ['GET', '/v1/pricingx'], ['GET', '/v1/adminx'],
    ]) expect(blockedInSelfhost(m, u), `${m} ${u}`).toBe(false);
  });
});

describe('secrets under the data dir', () => {
  it('generates secret and token once (0600) and reads the same values back', () => {
    const dir = tmp();
    const a = loadSelfhostEnv({ SELFHOST_DATA_DIR: dir });
    expect(a.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).toMatch(/^cas_[A-Za-z0-9_-]{43}$/);
    expect(statSync(path.join(dir, 'token')).mode & 0o777).toBe(0o600);
    const b = loadSelfhostEnv({ SELFHOST_DATA_DIR: dir });
    expect([b.secret, b.token]).toEqual([a.secret, a.token]);
    expect(a.allowedHosts).toEqual(['localhost', '127.0.0.1']);
    expect(a.extensionId).toBe(EXT);
    expect(a.telemetry).toBe(true);
    expect(loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, TELEMETRY: 'OFF' }).telemetry).toBe(false);
  });
  it('env overrides win; bad values stop the boot', () => {
    const dir = tmp();
    const s = loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, SELFHOST_SECRET: 'x'.repeat(40), SELFHOST_TOKEN: 'cas_' + 'a'.repeat(30) });
    expect([s.secret, s.token, s.tokenFromEnv]).toEqual(['x'.repeat(40), 'cas_' + 'a'.repeat(30), true]);
    expect(() => loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, SELFHOST_SECRET: 'short' })).toThrow(/32/);
    expect(() => loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, SELFHOST_TOKEN: 'nope' })).toThrow(/cas_/);
  });
  it('a non-loopback ALLOWED_HOSTS needs SELFHOST_PASSWORD', () => {
    const dir = tmp();
    expect(() => loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, ALLOWED_HOSTS: 'localhost,192.168.1.5' })).toThrow(/SELFHOST_PASSWORD/);
    expect(loadSelfhostEnv({ SELFHOST_DATA_DIR: dir, ALLOWED_HOSTS: 'localhost,192.168.1.5', SELFHOST_PASSWORD: 'pw' }).allowedHosts).toContain('192.168.1.5');
  });
  it('rotation writes a new token file', () => {
    const dir = tmp();
    const s = loadSelfhostEnv({ SELFHOST_DATA_DIR: dir });
    const old = s.token;
    const t = rotateToken(s);
    expect(t).not.toBe(old);
    expect(readFileSync(path.join(dir, 'token'), 'utf-8').trim()).toBe(t);
  });
  it('derives distinct secrets for IP_SALT, JWT and file keys, and a Strict, non-Secure cookie', () => {
    const d = derivedEnv(loadSelfhostEnv({ SELFHOST_DATA_DIR: tmp() }));
    expect(new Set([d.IP_SALT, d.JWT_SECRET]).size).toBe(2);
    expect(Buffer.from(d.FILE_ENC_KEY, 'base64')).toHaveLength(32);
    expect([d.COOKIE_SAMESITE, d.COOKIE_SECURE, d.ALLOWED_ORIGIN]).toEqual(['Strict', 'false', `chrome-extension://${EXT}`]);
  });
});

describe('sealed AI key (AES-256-GCM)', () => {
  it('round-trips, and fails with another secret, another aad or a flipped byte', () => {
    const secret = 'k'.repeat(64);
    const s = seal('sk-live-123', secret, 'ai');
    expect(s).not.toContain('sk-live');
    expect(unseal(s, secret, 'ai')).toBe('sk-live-123');
    expect(() => unseal(s, 'j'.repeat(64), 'ai')).toThrow();
    expect(() => unseal(s, secret, 'other')).toThrow();
    const b = Buffer.from(s, 'base64'); b[b.length - 1] ^= 1;
    expect(() => unseal(b.toString('base64'), secret, 'ai')).toThrow();
  });
});

describe('heartbeat schema', () => {
  it('lists exactly the six documented fields', () => {
    expect(Object.keys(heartbeatSchema.properties).sort()).toEqual(['ai_kind', 'boards_selected', 'install_id', 'jobs_active', 'runs_7d', 'version']);
    expect(heartbeatSchema.additionalProperties).toBe(false);
  });
});

describe('no-password mode: only this computer (security review M2)', () => {
  const ifaces = {
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    eth0: [{ family: 'IPv4', address: '172.26.0.7', netmask: '255.255.0.0', internal: false },
      { family: 'IPv6', address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', internal: false }],
    eth1: [{ family: 4, address: '10.89.3.5', netmask: '255.255.255.0', internal: false }],
  };
  const route = 'Iface\tDestination\tGateway \tFlags\neth0\t00000000\t01001AAC\t0003\neth0\t00001AAC\t00000000\t0001\n';
  it('derives the gateways of the attached networks and the default route', () => {
    expect(dockerGateways(ifaces, route).sort()).toEqual(['10.89.3.1', '172.26.0.1']);
    expect(dockerGateways({}, route)).toEqual(['172.26.0.1']);
  });
  it('accepts loopback and the gateways only', () => {
    const gw = dockerGateways(ifaces, route);
    for (const ip of ['127.0.0.1', '127.8.9.1', '::1', '::ffff:127.0.0.1', '172.26.0.1', '::ffff:172.26.0.1']) expect(isLocalPeer(ip, gw), ip).toBe(true);
    for (const ip of ['172.26.0.5', '192.168.1.50', '10.89.3.9', '203.0.113.5', '', undefined, '127.0.0.1.evil', '1270.0.0.1'])
      expect(isLocalPeer(ip, gw), String(ip)).toBe(false);
  });
});
