import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJobspressoFeed } from '../../sources/providers/jobspresso.mjs';

test('employer from job_listing:company; description prefers content:encoded', () => {
  const xml = `<rss><channel><item><title>Sr. PM</title><link>https://jobspresso.co/job/sr-pm/</link>
<pubDate>Fri, 16 Oct 2026 17:35:03 +0000</pubDate><job_listing:company>BlackCloak</job_listing:company>
<job_listing:location>United States</job_listing:location><description><![CDATA[short]]></description>
<content:encoded><![CDATA[<div>Full <b>body</b></div>]]></content:encoded></item></channel></rss>`;
  const [j] = parseJobspressoFeed(xml);
  assert.deepEqual([j.title, j.company, j.location, j.url, j.description],
    ['Sr. PM', 'BlackCloak', 'United States', 'https://jobspresso.co/job/sr-pm/', 'Full body']);
});
