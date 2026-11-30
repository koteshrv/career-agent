import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parseArticle, docsHref, docHeadings, docsEditUrl } from '../src/lib/articles.ts';

const dir = fileURLToPath(new URL('../../docs/self-hosting/', import.meta.url));
const ok = existsSync(dir);
const files = ok ? readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md') : [];
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');

test('docsHref: sibling pages become /docs routes, other repo files become GitHub links', () => {
  assert.equal(docsHref('quickstart.md'), '/docs/quickstart');
  assert.equal(docsHref('./updating.md#roll-back'), '/docs/updating#roll-back');
  assert.equal(docsHref('../UPGRADING.md'), 'https://github.com/koteshrv/career-agent/blob/main/docs/UPGRADING.md');
  assert.equal(docsHref('../../bridge'), 'https://github.com/koteshrv/career-agent/tree/main/bridge');
  assert.equal(docsHref('#top'), '#top');
  assert.equal(docsHref('https://example.com/a.md'), 'https://example.com/a.md');
  assert.equal(docsEditUrl('faq'), 'https://github.com/koteshrv/career-agent/blob/main/docs/self-hosting/faq.md');
});

test('docHeadings: GitHub-style ids, duplicates numbered, code fences skipped', () => {
  const h = docHeadings('# T\n## Use your CLI: the bridge\n```\n## not a heading\n```\n### Setup\n## Setup\n');
  assert.deepEqual(h.map((x) => x.id), ['use-your-cli-the-bridge', 'setup', 'setup-1']);
  assert.deepEqual(h.map((x) => x.level), [2, 3, 2]);
});

test('every self-hosting page parses; relative links and #fragments resolve', { skip: !ok && 'docs/ not present' }, () => {
  assert.ok(files.length > 0);
  const ids = new Map(files.map((f) => [f, new Set(docHeadings(parseArticle(f, read(f)).body).map((x) => x.id))]));
  for (const f of files) {
    const a = parseArticle(f, read(f));
    assert.ok(a.title.length <= 100 && a.description.length >= 50 && a.description.length <= 200, `${f}: title/description length`);
    for (const m of a.body.matchAll(/\]\(([^)\s]+)\)/g)) {
      const [file, frag] = m[1].split('#');
      if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
      const target = file ? resolve(dir, file) : resolve(dir, f);
      assert.ok(existsSync(target), `${f}: broken link ${m[1]}`);
      if (frag && target.endsWith('.md') && dirname(target) === resolve(dir)) {
        const name = target.slice(resolve(dir).length + 1);
        assert.ok(ids.get(name)?.has(frag), `${f}: no heading #${frag} in ${name}`);
      }
    }
  }
});
