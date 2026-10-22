// A board that fails must not look like an empty board: the bridge exits
// non-zero with the reason on stderr (runner.py only reads stdout as {jobs}).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import greenhouse from '../../sources/providers/greenhouse.mjs';
import lever from '../../sources/providers/lever.mjs';

const bridge = fileURLToPath(new URL('../../sources/bridge.mjs', import.meta.url));

test('bridge: unusable argv exits 1 with an error', () => {
  const r = spawnSync('node', [bridge, 'not json'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(JSON.parse(r.stdout).error, /PortalEntry/);
  assert.match(r.stderr, /PortalEntry/);
});

test('bridge: an entry with no provider exits 1', () => {
  const r = spawnSync('node', [bridge, JSON.stringify({ company: 'X', url: 'https://example.invalid/' })], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.ok(JSON.parse(r.stdout).error);
});

test('lever: an error body throws instead of returning zero jobs', async () => {
  const ctx = { fetchJson: async () => ({ ok: false, error: 'Document not found' }) };
  await assert.rejects(lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), /unexpected response/);
});

test('lever: an empty array is a genuinely empty board', async () => {
  const ctx = { fetchJson: async () => [] };
  assert.deepEqual(await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), []);
});

test('greenhouse: a large content=true board gets a long deadline (not the 10s default)', async () => {
  const seen = [];
  const ctx = { fetchJson: async (_u, o) => { seen.push(o.timeoutMs); return { jobs: [] }; } };
  await greenhouse.fetch({ name: 'X', careers_url: 'https://job-boards.greenhouse.io/x' }, ctx);
  assert.ok(seen[0] >= 30_000);
});
