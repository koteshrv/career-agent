import test from 'node:test';
import assert from 'node:assert/strict';
import tenstreet, {
  resolveTenstreetCompanyId,
  assertTenstreetUrl,
  parseTenstreetListing,
  parseTenstreetDetail,
} from '../../sources/providers/tenstreet.mjs';

test('id and resolveTenstreetCompanyId / detect', () => {
  assert.equal(tenstreet.id, 'tenstreet');
  const d = tenstreet.detect({ careers_url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=774' });
  assert.deepEqual(d, { url: 'https://pulse.tenstreet.com/share_app_index.php?company_id=774' });

  assert.equal(resolveTenstreetCompanyId({ board: '140868' }), '140868');
  assert.equal(resolveTenstreetCompanyId({ tenstreet: { companyId: '2337095' } }), '2337095');
  assert.equal(resolveTenstreetCompanyId({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertTenstreetUrl guards allowed hosts', () => {
  assert.equal(
    assertTenstreetUrl('https://pulse.tenstreet.com/share_app_index.php?company_id=774'),
    'https://pulse.tenstreet.com/share_app_index.php?company_id=774'
  );
  assert.throws(() => assertTenstreetUrl('http://pulse.tenstreet.com/'), /forbidden url protocol/);
  assert.throws(() => assertTenstreetUrl('https://evil.com/'), /forbidden url host/);
});

test('parseTenstreetListing extracts company name and job ids', () => {
  const html = `
    <html><body>
      <span id="carrier_detail_company_name">Covenant Transport</span>
      <div onclick="window.location='https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=123622&company_id=774&portal_user_id=0'"></div>
      <div onclick="window.location='https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=123622&company_id=774&portal_user_id=0'"></div>
      <div onclick="window.location='https://pulse.tenstreet.com/share_app_show_active_jobs.php?active_job_id=123623&company_id=774&portal_user_id=0'"></div>
    </body></html>
  `;
  const { company, jobIds } = parseTenstreetListing(html, '774', 'Fallback');
  assert.equal(company, 'Covenant Transport');
  assert.deepEqual(jobIds, ['123622', '123623']);
});

test('parseTenstreetDetail extracts title, description, location', () => {
  const html = `
    <html><body>
      <div id="job_title">CDL-A Dedicated Driver</div>
      <div id="job_description"><p>Haul freight across southern states.</p></div>
      <script>
        var active_job_array = [
          {"location_type":"select_states","value":"TX","state":""},
          {"location_type":"select_states","value":"OK","state":""}
        ];
      </script>
    </body></html>
  `;
  const detail = parseTenstreetDetail(html);
  assert.notEqual(detail, null);
  assert.equal(detail.title, 'CDL-A Dedicated Driver');
  assert.equal(detail.description, 'Haul freight across southern states.');
  assert.equal(detail.location, 'TX, OK, US');
});
