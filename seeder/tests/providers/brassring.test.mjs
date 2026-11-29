import test from 'node:test';
import assert from 'node:assert/strict';
import brassring, {
  resolveBrassringBoard,
  assertBrassringUrl,
  extractTokens,
  extractJobFields,
} from '../../sources/providers/brassring.mjs';

test('id and resolveBrassringBoard / detect', () => {
  assert.equal(brassring.id, 'brassring');
  const d = brassring.detect({ careers_url: 'https://sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=25416&siteid=6007' });
  assert.deepEqual(d, { url: 'https://sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=25416&siteid=6007' });

  assert.deepEqual(resolveBrassringBoard({ board: 'sjobs.brassring.com?partnerid=25416&siteid=6007' }), {
    host: 'sjobs.brassring.com',
    partner: '25416',
    site: '6007',
  });
  assert.deepEqual(resolveBrassringBoard({ careers_url: 'https://xjobs.brassring.com/TGnewUI/Search/Home/Home?SiteId=5496&PartnerId=26144' }), {
    host: 'xjobs.brassring.com',
    partner: '26144',
    site: '5496',
  });
  assert.equal(resolveBrassringBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertBrassringUrl guards allowed hosts', () => {
  assert.equal(
    assertBrassringUrl('https://sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=25416&siteid=6007'),
    'https://sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=25416&siteid=6007'
  );
  assert.throws(() => assertBrassringUrl('http://sjobs.brassring.com/'), /forbidden url protocol/);
  assert.throws(() => assertBrassringUrl('https://evil.com/'), /forbidden url host/);
});

test('extractTokens parses token and cookieValue', () => {
  const html = `
    <html><body>
      <input id="CookieValue" type="hidden" value="ENC_SESSION_123" />
      <input name="__RequestVerificationToken" type="hidden" value="RFT_TOKEN_456" />
    </body></html>
  `;
  const tokens = extractTokens(html);
  assert.notEqual(tokens, null);
  assert.equal(tokens.token, 'RFT_TOKEN_456');
  assert.equal(tokens.cookieValue, 'ENC_SESSION_123');
});

test('extractJobFields extracts QuestionName key-value pairs', () => {
  const item = {
    Questions: [
      { QuestionName: 'reqid', Value: '1001' },
      { QuestionName: 'jobtitle', Value: 'Software Engineer' },
      { QuestionName: 'jobdescription', Value: '<p>Build cloud services.</p>' },
    ]
  };
  const fields = extractJobFields(item);
  assert.equal(fields.reqid, '1001');
  assert.equal(fields.jobtitle, 'Software Engineer');
  assert.equal(fields.jobdescription, '<p>Build cloud services.</p>');
});
