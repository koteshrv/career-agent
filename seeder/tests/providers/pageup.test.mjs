import test from 'node:test';
import assert from 'node:assert/strict';
import pageup, {
  resolvePageUpBoard,
  assertPageUpUrl,
  parsePageUpListing,
} from '../../sources/providers/pageup.mjs';

test('id and resolvePageUpBoard / detect', () => {
  assert.equal(pageup.id, 'pageup');
  const d = pageup.detect({ careers_url: 'https://careers.pageuppeople.com/513/cw/en/listing/' });
  assert.deepEqual(d, { url: 'https://careers.pageuppeople.com/513/cw/en/listing/' });

  assert.equal(resolvePageUpBoard({ board: '513' }), '513');
  assert.equal(resolvePageUpBoard({ pageup: { institutionId: '798' } }), '798');
  assert.equal(resolvePageUpBoard({ careers_url: 'https://careers.pageuppeople.com/889/cw/en/job/123/sales' }), '889');
  assert.equal(resolvePageUpBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertPageUpUrl guards allowed hosts', () => {
  assert.equal(
    assertPageUpUrl('https://careers.pageuppeople.com/513/cw/en/search/?page-items=1000'),
    'https://careers.pageuppeople.com/513/cw/en/search/?page-items=1000'
  );
  assert.throws(() => assertPageUpUrl('http://careers.pageuppeople.com/'), /forbidden url protocol/);
  assert.throws(() => assertPageUpUrl('https://evil.com/'), /forbidden url host/);
});

test('parsePageUpListing extracts jobs, location, and summary', () => {
  const html = `
    <tr> 
      <td> 
        <a class="job-link" href="/513/cw/en/job/699026/specialist-hsw-business-improvement">Specialist - HSW Business Improvement</a> 
      </td> 
      <td> 
        <span class="location">Clayton campus</span> 
      </td> 
    </tr> 
    <tr class="summary"> 
      <td colspan="4">Monash University is seeking a Specialist to join the team.</td> 
    </tr>
    <tr> 
      <td> 
        <a class="job-link" href="/513/cw/en/job/699026/specialist-hsw-business-improvement">Specialist - HSW Business Improvement</a> 
      </td> 
    </tr>
  `;
  const jobs = parsePageUpListing(html, '513', 'Monash University');
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0], {
    title: 'Specialist - HSW Business Improvement',
    url: 'https://careers.pageuppeople.com/513/cw/en/job/699026/specialist-hsw-business-improvement',
    company: 'Monash University',
    location: 'Clayton campus',
    description: 'Monash University is seeking a Specialist to join the team.',
  });
});
