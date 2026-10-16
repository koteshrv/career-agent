import test from 'node:test';
import assert from 'node:assert/strict';
import personio, { parsePersonioXml, parsePersonioHtml } from '../../sources/providers/personio.mjs';

const H = 'acme.jobs.personio.de';
const XML = `<workzag-jobs>
<position><id>11</id><office>Berlin</office><name>Dev &amp; Ops</name><additionalOffices><office>Munich</office></additionalOffices>
<jobDescriptions>
 <jobDescription><name>About</name><value><![CDATA[<p>Hi &amp; welcome </position> trap</p>]]></value></jobDescription>
 <jobDescription><name>Tasks</name><value><![CDATA[<ul><li>Code</li></ul>]]></value></jobDescription>
</jobDescriptions><createdAt>2026-10-01T10:00:00+00:00</createdAt></position>
<position><id>12</id><office>Hamburg</office><name><![CDATA[Sales]]></name></position>
<position><id>x</id><name>Bad id</name></position>
</workzag-jobs>`;

test('detect only claims <slug>.jobs.personio.(de|com)', () => {
  assert.equal(personio.detect({ careers_url: `https://${H}/` }).url, `https://${H}/xml`);
  assert.equal(personio.detect({ careers_url: 'https://acme.jobs.personio.de.evil.example/' }), null);
  assert.equal(personio.detect({ careers_url: 'https://example.com' }), null);
});

test('xml: offices, postedAt, inline description even when a CDATA contains </position>', () => {
  const jobs = parsePersonioXml(XML, 'Acme', H);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Dev & Ops', url: `https://${H}/job/11`, location: 'Berlin, Munich', company: 'Acme',
    postedAt: Date.parse('2026-10-01T10:00:00Z'), description: 'Hi & welcome trap Code',
  });
  assert.equal(jobs[1].title, 'Sales');
  assert.equal(jobs[1].description, undefined);
  assert.deepEqual(parsePersonioXml(null, 'Acme', H), []);
});

test('html fallback parses job-box anchors', () => {
  const html = '<a class="x job-box y" href="/job/5?language=en"><h3>Dev</h3><span class="jobMetaText">Pune</span></a><a href="/other">no</a>';
  assert.deepEqual(parsePersonioHtml(html, 'Acme', H), [{ title: 'Dev', url: `https://${H}/job/5`, location: 'Pune', company: 'Acme' }]);
});

test('fetch falls back to the HTML page on a 404 feed', async () => {
  const calls = [];
  const ctx = { fetchText: async (u) => { calls.push(u); if (u.endsWith('/xml')) throw Object.assign(new Error('nf'), { status: 404 }); return '<a class="job-box" href="/job/9"><h3>T</h3></a>'; } };
  const jobs = await personio.fetch({ name: 'Acme', careers_url: `https://${H}` }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls[1], `https://${H}/?language=en`);
});
