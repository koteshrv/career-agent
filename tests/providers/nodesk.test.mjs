import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNodeskFeed } from '../../sources/providers/nodesk.mjs';

test('splits "Role at Company", keeps nodesk.co url, maps description', () => {
  const xml = `<rss><channel><item><title>AI Trainer at iMerit Technology</title><description> Label &amp; review data </description>
<pubDate>Wed, 14 Oct 2026 18:50:50 +0200</pubDate><link>https://nodesk.co/remote-jobs/imerit-ai-trainer/</link></item>
<item><title>Bad</title><link>http://nodesk.co/x</link></item></channel></rss>`;
  const jobs = parseNodeskFeed(xml);
  assert.equal(jobs.length, 1);
  assert.deepEqual([jobs[0].title, jobs[0].company, jobs[0].url, jobs[0].description],
    ['AI Trainer', 'iMerit Technology', 'https://nodesk.co/remote-jobs/imerit-ai-trainer/', 'Label & review data']);
});
