import test from 'node:test';
import assert from 'node:assert/strict';
import paycor, {
  resolvePaycorClientId,
  assertPaycorUrl,
  parsePaycorListing,
  parsePaycorDetail,
} from '../../sources/providers/paycor.mjs';

test('id and resolvePaycorClientId / detect', () => {
  assert.equal(paycor.id, 'paycor');
  const d = paycor.detect({ careers_url: 'https://recruitingbypaycor.com/career/CareerHome.action?clientId=8a7883c664f8df9e0165119e33353606' });
  assert.deepEqual(d, { url: 'https://recruitingbypaycor.com/career/CareerHome.action?clientId=8a7883c664f8df9e0165119e33353606' });

  assert.equal(resolvePaycorClientId({ board: '8a7883c664f8df9e0165119e33353606' }), '8a7883c664f8df9e0165119e33353606');
  assert.equal(resolvePaycorClientId({ paycor: { clientId: '4028F88B2456F3B601247CCB93D40FA2' } }), '4028f88b2456f3b601247ccb93d40fa2');
  assert.equal(resolvePaycorClientId({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertPaycorUrl guards allowed hosts', () => {
  assert.equal(
    assertPaycorUrl('https://recruitingbypaycor.com/career/CareerHome.action?clientId=8a7883c664f8df9e0165119e33353606'),
    'https://recruitingbypaycor.com/career/CareerHome.action?clientId=8a7883c664f8df9e0165119e33353606'
  );
  assert.throws(() => assertPaycorUrl('http://recruitingbypaycor.com/career'), /forbidden url protocol/);
  assert.throws(() => assertPaycorUrl('https://evil.com/career'), /forbidden url host/);
});

test('parsePaycorListing parses HTML rows', () => {
  const sampleHtml = `
    <div class="gnewtonCareerGroupRowClass">
      <a href="JobIntroduction.action?clientId=8a7883c664f8df9e0165119e33353606&id=8a7883c68f9a2345">Senior Engineer</a>
      <div class="gnewtonCareerGroupJobDescriptionClass">Austin, TX</div>
    </div>
    <div class="gnewtonCareerGroupRowClass">
      <a href="JobIntroduction.action?clientId=8a7883c664f8df9e0165119e33353606&id=8a7883c68f9a2345">Senior Engineer</a>
    </div>
    <div class="gnewtonCareerGroupRowClass">
      <a href="JobIntroduction.action?clientId=8a7883c664f8df9e0165119e33353606&id=8a7883c68f9a9999">Product Manager</a>
    </div>
  `;
  const jobs = parsePaycorListing(sampleHtml, 'Afiniti', '8a7883c664f8df9e0165119e33353606');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Senior Engineer',
    url: 'https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=8a7883c664f8df9e0165119e33353606&id=8a7883c68f9a2345',
    company: 'Afiniti',
    location: 'Austin, TX',
  });
  assert.equal(jobs[1].title, 'Product Manager');
});

test('parsePaycorDetail extracts description, title, location', () => {
  const sampleDetail = `
    <div id="gnewtonJobPosition"><b>Position:</b> Principal Architect</div>
    <div id="gnewtonJobLocationInfo"><b>Location:</b> San Francisco, CA</div>
    <div id="gnewtonJobDescriptionText"><p>We are seeking an architect to lead systems.</p></div>
  `;
  const detail = parsePaycorDetail(sampleDetail);
  assert.equal(detail.title, 'Principal Architect');
  assert.equal(detail.location, 'San Francisco, CA');
  assert.match(detail.description, /We are seeking an architect/);
});
