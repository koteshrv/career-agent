import test from 'node:test';
import assert from 'node:assert/strict';
import adpmyjobs, {
  resolveAdpMyJobsBoard,
  assertAdpMyJobsUrl,
  extractLocation,
  extractPostedAt,
  buildJobUrl,
} from '../../sources/providers/adpmyjobs.mjs';

test('id and resolveAdpMyJobsBoard / detect', () => {
  assert.equal(adpmyjobs.id, 'adpmyjobs');

  const d = adpmyjobs.detect({ careers_url: 'https://myjobs.adp.com/stellantisexternalcx/cx/job/5001207766206' });
  assert.deepEqual(d, { url: 'https://myjobs.adp.com/public/staffing/v1/career-site/stellantisexternalcx' });

  assert.equal(resolveAdpMyJobsBoard({ board: 'stellantisexternalcx' }), 'stellantisexternalcx');
  assert.equal(resolveAdpMyJobsBoard({ adpmyjobs: { board: 'afcindustries' } }), 'afcindustries');
  assert.equal(resolveAdpMyJobsBoard({ careers_url: 'https://myjobs.adp.com/jsmcareers/cx/job-details?reqId=123' }), 'jsmcareers');
  assert.equal(resolveAdpMyJobsBoard({ careers_url: 'https://evil.com/jobs' }), null);
  assert.equal(resolveAdpMyJobsBoard({}), null);
});

test('assertAdpMyJobsUrl guards allowed hosts', () => {
  assert.equal(
    assertAdpMyJobsUrl('https://myjobs.adp.com/public/staffing/v1/career-site/foo'),
    'https://myjobs.adp.com/public/staffing/v1/career-site/foo'
  );
  assert.equal(
    assertAdpMyJobsUrl('https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions'),
    'https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions'
  );
  assert.throws(() => assertAdpMyJobsUrl('http://myjobs.adp.com/foo'), /forbidden url protocol/);
  assert.throws(() => assertAdpMyJobsUrl('https://evil.com/foo'), /forbidden url host/);
});

test('extractLocation composes location parts', () => {
  const req = {
    requisitionLocations: [
      {
        address: {
          cityName: 'Auburn Hills',
          countrySubdivisionLevel1: { longName: 'Michigan' },
          country: { longName: 'United States' },
        },
      },
    ],
  };
  assert.equal(extractLocation(req), 'Auburn Hills, Michigan, United States');

  assert.equal(extractLocation({ requisitionLocations: [] }), '');
  assert.equal(extractLocation({}), '');
});

test('extractPostedAt parses date to epoch ms', () => {
  const ms = extractPostedAt({ postingDate: '2026-09-03T17:28:52Z' });
  assert.equal(typeof ms, 'number');
  assert.equal(new Date(ms).getUTCFullYear(), 2026);
  assert.equal(extractPostedAt({}), undefined);
});

test('buildJobUrl creates canonical job URL', () => {
  assert.equal(
    buildJobUrl('stellantisexternalcx', '5001'),
    'https://myjobs.adp.com/stellantisexternalcx/cx/job/5001'
  );
});

test('fetch successfully lists and hydrates jobs', async () => {
  const sentHeaders = [];
  const fakeCtx = {
    async fetchJson(url, opts = {}) {
      sentHeaders.push({ url, headers: opts.headers || {} });
      if (url.includes('/career-site/stellantisexternalcx')) {
        return {
          orgoid: 'G2QKPTS5DSF914GQ',
          clientName: 'Stellantis',
          supportedLanguages: [{ codeValue: 'en-US' }],
        };
      }
      if (url.includes('/job-requisitions?$top=50&$skip=0')) {
        return {
          count: 1,
          jobRequisitions: [
            {
              reqId: '5001',
              jobTitle: 'Sr. Software Engineer',
              postingDate: '2026-09-03T17:28:52Z',
              requisitionLocations: [
                {
                  address: {
                    cityName: 'Auburn Hills',
                    countrySubdivisionLevel1: { longName: 'Michigan' },
                    country: { longName: 'United States' },
                  },
                },
              ],
            },
          ],
        };
      }
      if (url.includes('/job-requisitions/5001')) {
        return {
          jobRequisitions: [
            {
              reqId: '5001',
              jobTitle: 'Sr. Software Engineer',
              jobDescription: '<p>Build <strong>great</strong> cars.</p>',
            },
          ],
        };
      }
      return { count: 0, jobRequisitions: [] };
    },
  };

  const jobs = await adpmyjobs.fetch({ board: 'stellantisexternalcx' }, fakeCtx);
  assert.equal(jobs.length, 1);
  const j = jobs[0];
  assert.equal(j.title, 'Sr. Software Engineer');
  assert.equal(j.company, 'Stellantis');
  assert.equal(j.location, 'Auburn Hills, Michigan, United States');
  assert.equal(j.url, 'https://myjobs.adp.com/stellantisexternalcx/cx/job/5001');
  assert.match(j.description, /Build great cars/);
  assert.equal(typeof j.postedAt, 'number');

  // Verify orgoid was sent on subsequent requests
  assert.equal(sentHeaders[0].headers.orgoid, undefined);
  assert.equal(sentHeaders[1].headers.orgoid, 'G2QKPTS5DSF914GQ');
  assert.equal(sentHeaders[1].headers['accept-language'], 'en-US');
  assert.equal(sentHeaders[2].headers.orgoid, 'G2QKPTS5DSF914GQ');
});

test('fetch throws when career site publishes no orgoid', async () => {
  const fakeCtx = {
    async fetchJson() {
      return { clientName: 'NoOrgoidCo' };
    },
  };
  await assert.rejects(
    () => adpmyjobs.fetch({ board: 'noorgoid' }, fakeCtx),
    /published no orgoid/
  );
});
