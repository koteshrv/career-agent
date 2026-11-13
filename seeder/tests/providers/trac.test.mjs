import test from 'node:test';
import assert from 'node:assert/strict';
import trac, {
  assertTracUrl,
  resolveTracFeed,
  parseTracHtml
} from '../../sources/providers/trac.mjs';

test('trac.id', () => {
  assert.equal(trac.id, 'trac');
});

test('assertTracUrl guards allowed hosts and protocols', () => {
  assert.equal(
    assertTracUrl('https://feeds.trac.jobs/job_list?feedid=105'),
    'https://feeds.trac.jobs/job_list?feedid=105'
  );
  assert.equal(
    assertTracUrl('https://apps.trac.jobs/job/UK/Manchester'),
    'https://apps.trac.jobs/job/UK/Manchester'
  );
  assert.throws(() => assertTracUrl('http://feeds.trac.jobs/jobs'), /forbidden url protocol/);
  assert.throws(() => assertTracUrl('https://evil.com/job_list'), /forbidden url host/);
  assert.throws(() => assertTracUrl('not-a-url'), /invalid URL/);
});

test('resolveTracFeed parses various entry configurations', () => {
  assert.deepEqual(resolveTracFeed({ trac: { feedId: 105 } }), { feedId: '105' });
  assert.deepEqual(resolveTracFeed({ trac: { feedid: '267' } }), { feedId: '267' });
  assert.deepEqual(resolveTracFeed({ board: '105' }), { feedId: '105' });
  assert.deepEqual(resolveTracFeed({ board: 'feed:10002' }), { feedId: '10002' });
  assert.deepEqual(
    resolveTracFeed({ careers_url: 'https://feeds.trac.jobs/job_list?feedid=105&SelfServiceRequest=true' }),
    { feedId: '105' }
  );
  assert.deepEqual(
    resolveTracFeed({ careers_url: '<script data-FeedID="105"></script>' }),
    { feedId: '105' }
  );
  assert.deepEqual(
    resolveTracFeed({ careers_url: 'https://example.nhs.uk/jobs?JobsBoardID="267"' }),
    { feedId: '267' }
  );
  assert.equal(resolveTracFeed({ careers_url: 'https://example.com/no-trac' }), null);
});

test('detect() returns url on match and null on junk', () => {
  assert.deepEqual(trac.detect({ provider: 'trac', board: '105' }), {
    url: 'https://feeds.trac.jobs/job_list?feedid=105'
  });
  assert.deepEqual(trac.detect({ careers_url: 'https://feeds.trac.jobs/job_list?feedid=267' }), {
    url: 'https://feeds.trac.jobs/job_list?feedid=267'
  });
  assert.deepEqual(trac.detect({ careers_url: 'https://apps.trac.jobs/careers' }), {
    url: 'https://apps.trac.jobs/careers'
  });
  assert.equal(trac.detect({ careers_url: 'https://example.com/careers' }), null);
  assert.equal(trac.detect(null), null);
  assert.equal(trac.detect({}), null);
});

test('parseTracHtml extracts jobs and decodes entities', () => {
  const html = `
    <ol data-testid="ordered-job-list">
      <li class="hj-job row-odd">
        <a href="/job/UK/Manchester/Manchester/Trust/Urgent_Care/Urgent_Care-v8331443?_ts=1" class="clearfix">
          <div class="hj-job-list-entry">
            <div class="hj-jobtitle hj-job-detail">Junior Sister &amp; Charge Nurse</div>
          </div>
          <div class="hj-job-details">
            <div class="hj-site hj-job-detail">Manchester &amp; Trafford Hospital</div>
          </div>
        </a>
      </li>
      <li class="hj-job row-even">
        <a href="/job/UK/Oxfordshire/Headington/OUH/Radiology/Radiology-v8365433" class="clearfix">
          <div class="hj-job-list-entry">
            <div class="hj-jobtitle hj-job-detail">Lead Radiographer</div>
          </div>
          <div class="hj-job-details">
            <div class="hj-site hj-job-detail">John Radcliffe Hospital</div>
          </div>
        </a>
      </li>
      <li class="not-a-job">
        <a href="/about">About Us</a>
      </li>
    </ol>
  `;

  const jobs = parseTracHtml(html, 'NHS Trust');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Junior Sister & Charge Nurse',
    url: 'https://apps.trac.jobs/job/UK/Manchester/Manchester/Trust/Urgent_Care/Urgent_Care-v8331443',
    company: 'NHS Trust',
    location: 'Manchester & Trafford Hospital'
  });
  assert.deepEqual(jobs[1], {
    title: 'Lead Radiographer',
    url: 'https://apps.trac.jobs/job/UK/Oxfordshire/Headington/OUH/Radiology/Radiology-v8365433',
    company: 'NHS Trust',
    location: 'John Radcliffe Hospital'
  });
});

test('parseTracHtml derives location from URL when hj-site is missing', () => {
  const html = `
    <li class="hj-job">
      <a href="/job/UK/Greater_Manchester/Manchester/Trust/Specialist/Specialist-v123">
        <div class="hj-jobtitle">Staff Nurse</div>
      </a>
    </li>
  `;
  const jobs = parseTracHtml(html, 'Trust');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].location, 'Manchester, Greater Manchester, UK');
});

test('fetch() enforces redirect: error and parses response', async () => {
  let requestedOpts = null;
  const mockCtx = {
    async fetchJson(url, opts) {
      requestedOpts = opts;
      return {
        content: `
          <li class="hj-job">
            <a href="/job/UK/Manchester/Manchester/Trust/Role/Role-v1">
              <div class="hj-jobtitle">Clinical Fellow</div>
              <div class="hj-site">Wythenshawe Hospital</div>
            </a>
          </li>
        `
      };
    }
  };

  const jobs = await trac.fetch({ name: 'MFT', board: '105' }, mockCtx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Clinical Fellow');
  assert.equal(requestedOpts.redirect, 'error');
});

test('fetch() returns [] on empty or contentless body', async () => {
  const emptyCtx = {
    async fetchJson() {
      return { content: '' };
    }
  };
  const jobs = await trac.fetch({ name: 'MFT', board: '105' }, emptyCtx);
  assert.deepEqual(jobs, []);

  const nullCtx = {
    async fetchJson() {
      return null;
    }
  };
  const nullJobs = await trac.fetch({ name: 'MFT', board: '105' }, nullCtx);
  assert.deepEqual(nullJobs, []);
});

test('fetch() throws on malformed body envelope', async () => {
  const badCtx = {
    async fetchJson() {
      return { content: 12345 };
    }
  };
  await assert.rejects(
    () => trac.fetch({ name: 'MFT', board: '105' }, badCtx),
    /expected object with content string/
  );
});

test('fetch() respects ctx.maxPages budget and propagates error unwrapped', async () => {
  let callCount = 0;
  const mockCtx = {
    maxPages: 1,
    async fetchJson() {
      callCount++;
      return {
        content: `
          <li class="hj-job">
            <a href="/job/UK/Manchester/Manchester/Trust/Role/Role-v1"><div class="hj-jobtitle">Role 1</div></a>
          </li>
        `
      };
    }
  };

  const jobs = await trac.fetch({ name: 'MFT', board: '105' }, mockCtx);
  assert.equal(callCount, 1);
  assert.equal(jobs.length, 1);

  const errorCtx = {
    maxPages: 1,
    async fetchJson() {
      throw new Error('Simulated budget error');
    }
  };

  await assert.rejects(
    () => trac.fetch({ name: 'MFT', board: '105' }, errorCtx),
    /Simulated budget error/
  );
});
