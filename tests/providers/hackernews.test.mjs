// tests/providers/hackernews.test.mjs — fixture-only tests for the HN "Who is hiring?" parser.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — hackernews');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/hackernews.mjs')).href);
  const { parseHnComment, resolveLatestThreadId } = mod;
  const eq = (name, got, want) => JSON.stringify(got) === JSON.stringify(want)
    ? pass(name) : fail(`${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

  if (mod.default.id === 'hackernews') pass('hackernews.id is "hackernews"');
  else fail('hackernews.id wrong');

  // Canonical pipe header: role is NOT the whole header, location is not the role.
  const a = parseHnComment(
    'Hedge (YC) | Founding Engineer | San Francisco | ONSITE | Full-time | $150K-$250K + 1-3% equity<p>Apply: <a href="https://hedge.com/careers" rel="nofollow">https://hedge.com/careers</a>');
  eq('canonical header → company/title/location/url', a,
    { title: 'Founding Engineer', url: 'https://hedge.com/careers', company: 'Hedge', location: 'San Francisco, ONSITE' });

  // Several roles in one post → one job, joined title; company URL annotation stripped.
  const b = parseHnComment('Typify.dev (https://typify.dev) | AI Engineer | Product Engineer | Remote<p>https://typify.dev');
  eq('multi-role header joins roles', [b.company, b.title, b.location], ['Typify.dev', 'AI Engineer; Product Engineer', 'Remote']);

  // Careers link wins over an earlier press link.
  const c = parseHnComment('Acme | Backend Engineer | NYC<p>Press: https://news.example.com/acme-raises<p>Apply https://jobs.lever.co/acme/123');
  eq('careers URL preferred over press link', c.url, 'https://jobs.lever.co/acme/123');

  // Role in first segment → company unknown (caller falls back to the URL host).
  const d = parseHnComment('Senior Python Backend Engineer | REMOTE (EMEA/APAC) | https://careers.reef.pl/');
  eq('role-first header leaves company empty', [d.company, d.title], ['', 'Senior Python Backend Engineer']);

  // No URL → per-comment permalink fallback keeps URLs unique.
  const e = parseHnComment('Acme | Designer | Remote', 'https://news.ycombinator.com/item?id=1');
  eq('permalink fallback', e.url, 'https://news.ycombinator.com/item?id=1');

  // Noise must be dropped, not turned into jobs.
  for (const [name, t] of [
    ['meta chatter', 'there used to be 800+ posts here :('],
    ['job seeker', 'I am iOS developer with 13 years of experience building apps'],
    ['free-form, no pipes', 'telli hiring in Eng, GTM, Design [Berlin] - https://telli.com/careers'],
    ['pipes but no role', 'Coast | Full-time | Hybrid in New York City<p>https://coastpay.com'],
    ['empty', ''],
  ]) {
    if (parseHnComment(t, 'https://news.ycombinator.com/item?id=2') === null) pass(`dropped: ${name}`);
    else fail(`should drop: ${name}`);
  }

  // Thread rollover: newest matching "Who is hiring?" wins; "Who wants to be hired?" is ignored.
  eq('resolveLatestThreadId skips "Who wants to be hired?"', resolveLatestThreadId({ hits: [
    { objectID: '2', title: 'Ask HN: Who wants to be hired? (October 2026)' },
    { objectID: '3', title: 'Ask HN: Who is hiring? (October 2026)' },
    { objectID: '4', title: 'Ask HN: Who is hiring? (September 2026)' },
  ] }), '3');
  eq('resolveLatestThreadId empty → null', resolveLatestThreadId({ hits: [] }), null);
} catch (err) {
  fail(`hackernews tests crashed: ${err.stack || err.message}`);
}
