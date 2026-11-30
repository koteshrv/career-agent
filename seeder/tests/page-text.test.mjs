import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markupToText, shouldAbortRequest } from '../sources/page-text.mjs';

test('markupToText unescapes Greenhouse-style escaped markup, keeps list lines, no cap', () => {
  const body = 'x '.repeat(3000);
  const out = markupToText(`&lt;p&gt;About &amp;amp; us&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;li&gt;SQL&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;${body}&lt;/p&gt;`);
  assert.ok(out.startsWith('About & us\nPython\nSQL\n'));
  assert.ok(!/[<>]|&lt;|&amp;/.test(out));
  assert.ok(out.length > 5000);
});

test('shouldAbortRequest judges by resourceType, not file extension', () => {
  // The old extension regex let these through: 10-40 same-host requests per render.
  assert.equal(shouldAbortRequest('stylesheet', 'https://x.com/_next/static/css/a1b2'), true);
  assert.equal(shouldAbortRequest('image', 'https://x.com/img?id=7'), true);
  assert.equal(shouldAbortRequest('font', 'https://x.com/f/inter-regular'), true);
  assert.equal(shouldAbortRequest('media', 'https://x.com/clip'), true);
  assert.equal(shouldAbortRequest('other', 'https://x.com/beacon'), true);
  // An SPA renders the JD from these, so they must survive.
  assert.equal(shouldAbortRequest('document', 'https://x.com/job/1'), false);
  assert.equal(shouldAbortRequest('script', 'https://x.com/_next/static/chunks/main'), false);
  assert.equal(shouldAbortRequest('xhr', 'https://x.com/api/job/1'), false);
  assert.equal(shouldAbortRequest('fetch', 'https://x.com/api/job/1'), false);
  // Trackers stay blocked whatever their type.
  assert.equal(shouldAbortRequest('script', 'https://www.googletagmanager.com/gtm.js'), true);
  assert.equal(shouldAbortRequest('xhr', 'https://bat.bing.com/action/0'), true);
  assert.equal(shouldAbortRequest('script', ''), false);
});

test('htmlToTextFull: a run of stray quotes inside a tag does not backtrack exponentially', async () => {
  const { htmlToTextFull } = await import('../sources/detail/_text.mjs');
  const t = Date.now();
  htmlToTextFull('<p ' + '""'.repeat(5000) + ' text');
  assert.ok(Date.now() - t < 1000);
  assert.equal(htmlToTextFull('<p normal"="">Hello</p>').trim(), 'Hello');
});
