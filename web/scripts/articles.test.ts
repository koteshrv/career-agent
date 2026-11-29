import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parseArticle, sortArticles, formatDate } from '../src/lib/articles.ts';

test('frontmatter: quoted values, updated falls back to date, body trimmed', () => {
  const a = parseArticle('x', '---\ntitle: "A: b"\ndescription: d\ndate: 2026-10-18\norder: 2\n---\n\n# Hi\n');
  assert.deepEqual(a, { slug: 'x', title: 'A: b', description: 'd', date: '2026-10-18', updated: '2026-10-18', order: 2, body: '# Hi' });
  assert.throws(() => parseArticle('y', '# no frontmatter'), /missing frontmatter/);
  assert.throws(() => parseArticle('z', '---\ntitle: t\n---\nbody'), /needs description/);
});

test('help sorts by order, blog newest first; dates ignore the reader time zone', () => {
  const mk = (slug: string, date: string, order: number) => ({ slug, title: slug, description: '', date, updated: date, order, body: '' });
  assert.deepEqual(sortArticles('help', [mk('b', '2026-01-01', 2), mk('a', '2026-02-01', 1)]).map((a) => a.slug), ['a', 'b']);
  assert.deepEqual(sortArticles('blog', [mk('old', '2026-01-01', 0), mk('new', '2026-02-01', 0)]).map((a) => a.slug), ['new', 'old']);
  assert.equal(formatDate('2026-10-18'), '18 October 2026');
});

test('every content file parses', () => {
  for (const dir of ['help', 'blog']) {
    for (const f of readdirSync(new URL(`../content/${dir}/`, import.meta.url))) {
      parseArticle(f, readFileSync(new URL(`../content/${dir}/${f}`, import.meta.url), 'utf8'));
    }
  }
});
