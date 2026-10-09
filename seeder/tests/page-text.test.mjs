import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markupToText } from '../sources/page-text.mjs';

test('markupToText unescapes Greenhouse-style escaped markup, keeps list lines, no cap', () => {
  const body = 'x '.repeat(3000);
  const out = markupToText(`&lt;p&gt;About &amp;amp; us&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;li&gt;SQL&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;${body}&lt;/p&gt;`);
  assert.ok(out.startsWith('About & us\nPython\nSQL\n'));
  assert.ok(!/[<>]|&lt;|&amp;/.test(out));
  assert.ok(out.length > 5000);
});
