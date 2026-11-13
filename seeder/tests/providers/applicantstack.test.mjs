import test from 'node:test';
import assert from 'node:assert/strict';
import applicantstack, {
  resolveApplicantStackTenant,
  assertApplicantStackUrl,
  parseApplicantStackListing,
  parseApplicantStackDetail,
} from '../../sources/providers/applicantstack.mjs';

test('id and resolveApplicantStackTenant / detect', () => {
  assert.equal(applicantstack.id, 'applicantstack');
  const d = applicantstack.detect({ careers_url: 'https://ozarkhealth.applicantstack.com/x/openings' });
  assert.deepEqual(d, { url: 'https://ozarkhealth.applicantstack.com/x/openings' });

  assert.equal(resolveApplicantStackTenant({ board: 'smartautocare' }), 'smartautocare');
  assert.equal(resolveApplicantStackTenant({ applicantstack: { tenant: 'ama-consult' } }), 'ama-consult');
  assert.equal(resolveApplicantStackTenant({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertApplicantStackUrl guards allowed hosts', () => {
  assert.equal(
    assertApplicantStackUrl('https://ozarkhealth.applicantstack.com/x/openings'),
    'https://ozarkhealth.applicantstack.com/x/openings'
  );
  assert.throws(() => assertApplicantStackUrl('http://ozarkhealth.applicantstack.com/'), /forbidden url protocol/);
  assert.throws(() => assertApplicantStackUrl('https://evil.com/'), /forbidden url host/);
});

test('parseApplicantStackListing extracts rows and total', () => {
  const html = `
    <div id="data-table">
      <table>
        <tr><td><a href="/x/detail/a23rqqeoethg">Accountant</a></td></tr>
        <tr><td><a href="/x/detail/a23rqqeoethg">Accountant</a></td></tr>
        <tr><td><a href="/x/detail/a24rqqabc123">Staff Nurse</a></td></tr>
      </table>
    </div>
    <div class="tablepager">Showing 1 - 2 of 2</div>
  `;
  const { jobs, total } = parseApplicantStackListing(html, 'ozarkhealth', 'Ozark Health');
  assert.equal(jobs.length, 2);
  assert.equal(total, 2);
  assert.deepEqual(jobs[0], {
    title: 'Accountant',
    url: 'https://ozarkhealth.applicantstack.com/x/detail/a23rqqeoethg',
    company: 'Ozark Health',
  });
});

test('parseApplicantStackDetail extracts ld+json data', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "title": "Accountant",
        "datePosted": "2026-10-10T00:00:00Z",
        "description": "<p>Handle accounting tasks.</p>",
        "jobLocation": {
          "@type": "Place",
          "address": {
            "addressLocality": "Clinton",
            "addressRegion": "AR",
            "addressCountry": "United States"
          }
        }
      }
      </script>
    </head></html>
  `;
  const detail = parseApplicantStackDetail(html);
  assert.notEqual(detail, null);
  assert.equal(detail.description, 'Handle accounting tasks.');
  assert.equal(detail.location, 'Clinton, AR, United States');
  assert.equal(detail.postedAt, Date.parse('2026-10-10T00:00:00Z'));
});
