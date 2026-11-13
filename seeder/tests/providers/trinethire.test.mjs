import test from 'node:test';
import assert from 'node:assert/strict';
import trinethire, { resolveBoard, mapEmploymentType, parseTrinetHireJobs } from '../../sources/providers/trinethire.mjs';

const HTML_FIXTURE = `
<!DOCTYPE html><html><head><title>Careers at Automox Inc.</title></head>
<body>
  <table class="job-list">
    <tbody>
      <tr class="job" id="position_1">
        <td><a href="/companies/16150-automox-inc/jobs/26497-senior-software-engineer">Senior Software Engineer &amp; Architect</a></td>
        <td class="type">Full-time</td>
        <td class="location">Remote in the Midwest</td>
      </tr>
      <tr class="job" id="position_2">
        <td><a href="/companies/16150-automox-inc/jobs/26497-senior-software-engineer">Senior Software Engineer Duplicate</a></td>
        <td class="type">Full-time</td>
        <td class="location">Remote</td>
      </tr>
      <tr class="job" id="position_3">
        <td><a href="/companies/16150-automox-inc/jobs/13870-product-manager">Product Manager</a></td>
        <td class="type">Contractor</td>
        <td class="location">Boulder, CO</td>
      </tr>
    </tbody>
  </table>
</body></html>
`;

function mockCtx({ html = HTML_FIXTURE } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return reply(html);
    },
  };
}

test('id, detect and board resolution', () => {
  assert.equal(trinethire.id, 'trinethire');
  assert.equal(
    trinethire.detect({ careers_url: 'https://app.trinethire.com/companies/16150-automox-inc/jobs' }).url,
    'https://app.trinethire.com/companies/16150-automox-inc/jobs',
  );
  assert.equal(
    resolveBoard({ url: 'https://app.trinethire.com/companies/31905/jobs' }),
    '31905',
  );
  assert.equal(
    resolveBoard({ trinethire: { board: '12345-slug' } }),
    '12345-slug',
  );
  assert.equal(resolveBoard({ careers_url: 'https://example.com' }), null);
  assert.equal(resolveBoard(null), null);
});

test('mapEmploymentType maps standard picklists', () => {
  assert.equal(mapEmploymentType('Full-time'), 'full_time');
  assert.equal(mapEmploymentType('Part-time'), 'part_time');
  assert.equal(mapEmploymentType('Contractor'), 'contract');
  assert.equal(mapEmploymentType('Temporary'), 'contract');
  assert.equal(mapEmploymentType('Intern'), 'internship');
  assert.equal(mapEmploymentType('unknown'), undefined);
});

test('parseTrinetHireJobs parses html table, dedups and decodes entities', () => {
  const jobs = parseTrinetHireJobs(HTML_FIXTURE, 'Automox');
  assert.equal(jobs.length, 2);

  assert.deepEqual(jobs[0], {
    title: 'Senior Software Engineer & Architect',
    url: 'https://app.trinethire.com/companies/16150-automox-inc/jobs/26497-senior-software-engineer',
    company: 'Automox Inc.',
    location: 'Remote in the Midwest',
    employmentType: 'full_time',
    workMode: 'remote',
  });

  assert.deepEqual(jobs[1], {
    title: 'Product Manager',
    url: 'https://app.trinethire.com/companies/16150-automox-inc/jobs/13870-product-manager',
    company: 'Automox Inc.',
    location: 'Boulder, CO',
    employmentType: 'contract',
  });
});

test('empty body is an empty board', () => {
  assert.deepEqual(parseTrinetHireJobs(''), []);
  assert.deepEqual(parseTrinetHireJobs('<html><body>no jobs</body></html>'), []);
});

test('fetch: calls company URL with redirect:error', async () => {
  const ctx = mockCtx();
  const jobs = await trinethire.fetch(
    { careers_url: 'https://app.trinethire.com/companies/16150-automox-inc/jobs' },
    ctx,
  );
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(
    ctx.calls[0].url,
    'https://app.trinethire.com/companies/16150-automox-inc/jobs',
  );
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('fetch: fails loud on invalid board', async () => {
  const bad = mockCtx();
  await assert.rejects(
    trinethire.fetch({ careers_url: 'https://example.com' }, bad),
    /cannot derive company board/,
  );
});
