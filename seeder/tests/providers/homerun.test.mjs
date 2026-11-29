import test from 'node:test';
import assert from 'node:assert/strict';
import homerun, {
  resolveHomerunTenant,
  assertHomerunUrl,
  parseHomerunFeed,
} from '../../sources/providers/homerun.mjs';

test('id and resolveHomerunTenant / detect', () => {
  assert.equal(homerun.id, 'homerun');
  const d = homerun.detect({ careers_url: 'https://feed.homerun.co/douglas' });
  assert.deepEqual(d, { url: 'https://feed.homerun.co/douglas' });

  assert.equal(resolveHomerunTenant({ board: 'autokan' }), 'autokan');
  assert.equal(resolveHomerunTenant({ homerun: { tenant: 'preston-palace' } }), 'preston-palace');
  assert.equal(resolveHomerunTenant({ careers_url: 'https://douglas.homerun.co' }), 'douglas');
  assert.equal(resolveHomerunTenant({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertHomerunUrl guards allowed hosts', () => {
  assert.equal(assertHomerunUrl('https://feed.homerun.co/douglas'), 'https://feed.homerun.co/douglas');
  assert.throws(() => assertHomerunUrl('http://feed.homerun.co/douglas'), /forbidden url protocol/);
  assert.throws(() => assertHomerunUrl('https://evil.com/douglas'), /forbidden url host/);
});

test('parseHomerunFeed extracts Atom entries properly', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" ?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <title type="text">Customer Service Agent</title>
      <link rel="alternate" type="text/html" href="https://vacatures.douglas.nl/agent"></link>
      <id>job_123</id>
      <description type="html"><![CDATA[<p>Help our customers with care.</p>]]></description>
      <location><name>Nijmegen, Netherlands</name></location>
      <type><name>Full-time</name></type>
      <updated>2026-10-15T10:00:00Z</updated>
    </entry>
    <entry>
      <title type="text">Customer Service Agent</title>
      <link rel="alternate" type="text/html" href="https://vacatures.douglas.nl/agent"></link>
      <id>job_123</id>
    </entry>
    <entry>
      <title type="text">Remote Data Analyst</title>
      <link rel="alternate" type="text/html" href="https://vacatures.douglas.nl/analyst"></link>
      <id>job_456</id>
      <location><name>Remote</name></location>
      <type><name>Stage</name></type>
    </entry>
  </feed>`;

  const jobs = parseHomerunFeed(xml, 'Douglas', 'douglas');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Customer Service Agent',
    url: 'https://vacatures.douglas.nl/agent',
    company: 'Douglas',
    location: 'Nijmegen, Netherlands',
    description: 'Help our customers with care.',
    employment_type: 'full_time',
    postedAt: Date.parse('2026-10-15T10:00:00Z'),
  });
  assert.equal(jobs[1].work_model, 'remote');
  assert.equal(jobs[1].employment_type, 'internship');
});
