// tests/providers/curated-feeds.test.mjs — fixture-only parser tests for cryptocurrencyjobs, larajobs, a16z-speedrun-talent.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — cryptocurrencyjobs / larajobs / a16z-speedrun-talent');
const load = (n) => import(pathToFileURL(join(ROOT, `providers/${n}.mjs`)).href);
const eq = (name, got, want) => JSON.stringify(got) === JSON.stringify(want)
  ? pass(name) : fail(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

try {
  const { parseCryptocurrencyJobsRss, splitTitle } = await load('cryptocurrencyjobs');
  eq('splitTitle uses the last " at "', splitTitle('Head of Growth at Lisk'), { title: 'Head of Growth', company: 'Lisk' });
  const [c] = parseCryptocurrencyJobsRss(`<rss><channel><title>x</title><item><title>Social Media &amp;amp; Growth Lead at Lisk</title>
    <link>https://cryptocurrencyjobs.co/marketing/lisk-lead/</link><pubDate>Tue, 13 Oct 2026 16:05:13 +0000</pubDate>
    <description><![CDATA[Grow it]]></description></item></channel></rss>`);
  eq('crypto item (double-encoded &amp; fixed, company split)', [c.title, c.company, c.location, c.description, c.url],
    ['Social Media & Growth Lead', 'Lisk', 'Remote', 'Grow it', 'https://cryptocurrencyjobs.co/marketing/lisk-lead/']);

  const { parseLarajobsFeed } = await load('larajobs');
  const [l] = parseLarajobsFeed(`<rss xmlns:job="x"><channel><item><title>Senior Laravel Dev</title><link>https://larajobs.com/job/1</link>
    <pubDate>Tue, 13 Oct 2026 16:05:13 +0000</pubDate><job:location><![CDATA[Remote (EU)]]></job:location>
    <job:company><![CDATA[Eventhub GmbH]]></job:company></item></channel></rss>`);
  eq('larajobs item', [l.title, l.company, l.location, l.url], ['Senior Laravel Dev', 'Eventhub GmbH', 'Remote (EU)', 'https://larajobs.com/job/1']);

  const { normalizeSpeedrunJob } = await load('a16z-speedrun-talent');
  const s = normalizeSpeedrunJob({ id: 'a', title: 'ML Engineer', company: 'Apex Space', url: 'https://speedrun-talent-network.com/jobs/ml-apex', location: 'Los Angeles' }, 'fallback');
  eq('speedrun job keeps employer name', [s?.title, s?.company, s?.location], ['ML Engineer', 'Apex Space', 'Los Angeles']);
} catch (err) {
  fail(`curated-feeds tests crashed: ${err.stack || err.message}`);
}
