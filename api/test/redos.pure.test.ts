import { describe, expect, it } from 'vitest';
import { trimTrailingSlashes } from '../src/strings';
import { companyBase } from '../src/companyName';
import { scrub } from '../src/events';
import { decodeHtmlEntities } from '../src/logos';

const fast = (f: () => unknown) => {
  const t = Date.now();
  f();
  expect(Date.now() - t).toBeLessThan(200);
};

describe('linear-time string cleanup', () => {
  it('trims trailing slashes', () => {
    expect(trimTrailingSlashes('https://x.test/v1///')).toBe('https://x.test/v1');
    expect(trimTrailingSlashes('///')).toBe('');
    fast(() => trimTrailingSlashes('/'.repeat(200_000) + 'a'));
  });
  it('companyBase keeps its meaning and survives a long run of spaces', () => {
    expect(companyBase('Cisco (cisco)')).toBe('Cisco');
    expect(companyBase('Acme (a (b))')).toBe('Acme (a (b))');
    fast(() => companyBase('a' + ' '.repeat(200_000) + '('));
  });
  it('scrub still blanks emails and survives a long run of "+"', () => {
    expect(scrub('mail me@x.io now', 50)).toBe('mail [email] now');
    fast(() => scrub('+'.repeat(20_000) + '@', 300_000));
  });
});

describe('decodeHtmlEntities', () => {
  it('decodes &amp; last, so "&amp;lt;" stays the text "&lt;"', () => {
    expect(decodeHtmlEntities('&amp;lt;b&amp;gt; &lt;i&gt; &amp;')).toBe('&lt;b&gt; <i> &');
  });
});
