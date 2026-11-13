import test from 'node:test';
import assert from 'node:assert/strict';
import loxo, {
  resolveLoxoBoard,
  assertLoxoUrl,
  decodeLoxoExternalId,
  extractLoxoLocation,
  parseLoxoListing,
  parseLoxoDetail,
} from '../../sources/providers/loxo.mjs';

test('id and resolveLoxoBoard / detect', () => {
  assert.equal(loxo.id, 'loxo');
  const d = loxo.detect({ careers_url: 'https://fitnext.app.loxo.co/fitnext' });
  assert.deepEqual(d, { url: 'https://fitnext.app.loxo.co/fitnext' });

  assert.equal(resolveLoxoBoard({ board: 'fitnext.app.loxo.co/fitnext' }), 'fitnext.app.loxo.co/fitnext');
  assert.equal(resolveLoxoBoard({ careers_url: 'https://app.loxo.co/agile-recruiter?sort=asc' }), 'app.loxo.co/agile-recruiter');
  assert.equal(resolveLoxoBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertLoxoUrl guards allowed hosts', () => {
  assert.equal(
    assertLoxoUrl('https://fitnext.app.loxo.co/fitnext'),
    'https://fitnext.app.loxo.co/fitnext'
  );
  assert.equal(
    assertLoxoUrl('https://app.loxo.co/agile-recruiter'),
    'https://app.loxo.co/agile-recruiter'
  );
  assert.throws(() => assertLoxoUrl('http://app.loxo.co/test'), /forbidden url protocol/);
  assert.throws(() => assertLoxoUrl('https://evil.com/'), /forbidden url host/);
});

test('decodeLoxoExternalId and extractLoxoLocation', () => {
  assert.equal(decodeLoxoExternalId('NDI0NzQtN3RzZTNpa2M2NDJ5emowdg=='), '42474-7tse3ikc642yzj0v');
  assert.equal(extractLoxoLocation('Staff / Principal Engineer Location: Bogotá, Colombia Salary: $100k-$150k'), 'Bogotá, Colombia');
  assert.equal(extractLoxoLocation('Software Engineer Location: Austin, TX'), 'Austin, TX');
  assert.equal(extractLoxoLocation('No location marker'), '');
});

test('parseLoxoListing and parseLoxoDetail', () => {
  const listingHtml = `
    <div>
      <a class="job-title" href="/job/NDI0NzQtM3Awa3JxYmNzMm85NGg0Mg==">AI Product Engineer</a>
      <a class="job-title" href="/job/NDI0NzQtM3Awa3JxYmNzMm85NGg0Mg==">AI Product Engineer</a>
    </div>
  `;
  const jobs = parseLoxoListing(listingHtml, 'fitnext.app.loxo.co', 'FitNext');
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0], {
    title: 'AI Product Engineer',
    url: 'https://fitnext.app.loxo.co/job/NDI0NzQtM3Awa3JxYmNzMm85NGg0Mg==',
    company: 'FitNext',
  });

  const detailHtml = `
    <html><head>
      <meta property="og:title" content="AI Product Engineer | FitNext" />
      <meta property="og:description" content="Role overview Location: Remote, US Salary: Competitive" />
      <script type="application/json">{"description":"<p>Lead AI product development.</p>"}</script>
    </head></html>
  `;
  const detail = parseLoxoDetail(detailHtml);
  assert.equal(detail.title, 'AI Product Engineer');
  assert.equal(detail.location, 'Remote, US');
  assert.equal(detail.description, 'Lead AI product development.');
});
