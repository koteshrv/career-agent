import test from 'node:test';
import assert from 'node:assert/strict';
import paycom, {
  resolvePaycomClientKey,
  assertPaycomUrl,
  extractSessionJWT,
  extractMantleHost,
  parsePaycomPreviews,
} from '../../sources/providers/paycom.mjs';

test('id and resolvePaycomClientKey / detect', () => {
  assert.equal(paycom.id, 'paycom');
  const d = paycom.detect({ careers_url: 'https://www.paycomonline.net/v4/ats/web.php/portal/0c46774eb61f343c911be787715ae6f2/career-page' });
  assert.deepEqual(d, { url: 'https://www.paycomonline.net/v4/ats/web.php/portal/0c46774eb61f343c911be787715ae6f2/career-page' });

  assert.equal(resolvePaycomClientKey({ board: '0c46774eb61f343c911be787715ae6f2' }), '0c46774eb61f343c911be787715ae6f2');
  assert.equal(resolvePaycomClientKey({ paycom: { clientKey: '1A42347BA146BDD884AC51A0BDA04148' } }), '1A42347BA146BDD884AC51A0BDA04148');
  assert.equal(resolvePaycomClientKey({ careers_url: 'https://www.paycomonline.net/v4/ats/web.php/jobs/ViewJobDetails?job=2844&clientkey=3b4555a93baac45919556b5f901f7b83' }), '3b4555a93baac45919556b5f901f7b83');
  assert.equal(resolvePaycomClientKey({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertPaycomUrl guards allowed hosts', () => {
  assert.equal(assertPaycomUrl('https://www.paycomonline.net/v4/ats/web.php/portal/123/jobs/1'), 'https://www.paycomonline.net/v4/ats/web.php/portal/123/jobs/1');
  assert.equal(assertPaycomUrl('https://portal-applicant-tracking.us-cent.paycomonline.net/api/ats/company-name'), 'https://portal-applicant-tracking.us-cent.paycomonline.net/api/ats/company-name');
  assert.throws(() => assertPaycomUrl('http://www.paycomonline.net/'), /forbidden url protocol/);
  assert.throws(() => assertPaycomUrl('https://evil.com/'), /forbidden url host/);
});

test('extractSessionJWT and extractMantleHost', () => {
  const page = `
    <html><head><script>
    configsFromHost = {"sessionJWT":"JWT_SECRET_TOKEN_123","atsPortalMantleServiceUrl":"https:\/\/portal-applicant-tracking.us-cent.paycomonline.net\/"};
    </script></head></html>
  `;
  assert.equal(extractSessionJWT(page), 'JWT_SECRET_TOKEN_123');
  assert.equal(extractMantleHost(page), 'https://portal-applicant-tracking.us-cent.paycomonline.net');
});

test('parsePaycomPreviews normalizes previews and formats jobs', () => {
  const previews = [
    {
      jobId: 72984,
      jobTitle: 'Shipping Facilitator',
      positionType: 'Full Time',
      remoteType: '',
      locations: 'El Reno, OK',
      description: '<p>Organizing and shipping orders.</p>',
    },
    {
      jobId: 72984, // dupe
      jobTitle: 'Shipping Facilitator',
    },
    {
      jobId: 72985,
      jobTitle: 'Remote Support Engineer',
      positionType: 'Part Time',
      remoteType: 'remote',
      locations: '',
      description: 'Customer assistance',
    },
  ];

  const jobs = parsePaycomPreviews(previews, 'Gemini Industries', '0c46774eb61f343c911be787715ae6f2');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Shipping Facilitator',
    url: 'https://www.paycomonline.net/v4/ats/web.php/portal/0c46774eb61f343c911be787715ae6f2/jobs/72984',
    company: 'Gemini Industries',
    location: 'El Reno, OK',
    employment_type: 'full_time',
    description: 'Organizing and shipping orders.',
  });
  assert.equal(jobs[1].work_model, 'remote');
  assert.equal(jobs[1].employment_type, 'part_time');
});
