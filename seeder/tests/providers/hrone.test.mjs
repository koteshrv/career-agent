import test from 'node:test';
import assert from 'node:assert/strict';
import hrone, { parseHronePortalUrl, parseHroneRows } from '../../sources/providers/hrone.mjs';

const PORTAL = 'https://career.hrone.cloud/career-portal?appId=A&dc=addverb&rqt=RQT&cc=CC';
const row = (n) => ({ jobTitle: `Job ${n}`, seniorityName: 'Software', encryptedPositionId: `id${n}`, preferredLocation: 'Noida', jobCode: `C${n}` });

test('portal url parsing and detect', () => {
  assert.deepEqual(parseHronePortalUrl(PORTAL), { cc: 'CC', rqt: 'RQT', appId: 'A', dc: 'addverb', portal: PORTAL });
  assert.equal(parseHronePortalUrl('https://example.com/?cc=1&rqt=2'), null);
  assert.ok(hrone.detect({ careers_url: PORTAL }));
  assert.equal(hrone.detect({ careers_url: 'https://hr1.to/9c16d2' }), null);
});

test('rows map and bad shape throws', () => {
  const [j] = parseHroneRows([row(1), { jobTitle: '' }], 'Addverb', PORTAL);
  assert.deepEqual(j, { title: 'Job 1', url: `${PORTAL}&positionId=id1`, company: 'Addverb', location: 'Noida', jobCode: 'C1', department: 'Software' });
  assert.throws(() => parseHroneRows({ error: 1 }, 'x', PORTAL));
});

test('pages until a short page; empty board is []', async () => {
  const pages = [Array.from({ length: 15 }, (_, i) => row(i)), [row(99)]];
  const bodies = [];
  const ctx = { sleep: async () => {}, fetchJson: async (_u, o) => { bodies.push(JSON.parse(o.body)); return pages.shift(); } };
  const jobs = await hrone.fetch({ name: 'Addverb', careers_url: PORTAL }, ctx);
  assert.equal(jobs.length, 16);
  assert.equal(bodies[1].pagination.pageNumber, 2);
  assert.equal(bodies[0].companyCode, 'CC');
  assert.deepEqual(await hrone.fetch({ careers_url: PORTAL }, { sleep: async () => {}, fetchJson: async () => [] }), []);
});
