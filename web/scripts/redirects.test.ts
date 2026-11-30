import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// public/404.html switches off Cloudflare Pages' SPA fallback, so every client route needs a rule in public/_redirects.
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const rules = readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8');
// Built to real files by scripts/build-content.mjs, so they need no rule.
const STATIC = new Set(['privacy', 'terms', 'refund', 'shipping', 'contact', 'about', 'methodology', 'help', 'docs', 'blog', 'compare']);
// Top-level app pages prerendered by build-content.mjs (PRERENDER): a bare rule would cover the built file. Their sub-routes still need rules.
const PRERENDERED = new Set(['jobs', 'companies', 'skills', 'insights', 'pricing', 'extension']);

test('every App.tsx route is served by a _redirects rule or a static page', () => {
  const missing = new Set<string>();
  // Routes behind `SELFHOST &&` exist only in the self-hosted build, which has no _redirects (nginx serves the shell).
  const hosted = app.split('\n').filter((l) => !l.includes('SELFHOST &&')).join('\n');
  for (const [, path] of hosted.matchAll(/<Route path="\/([^"]+)"/g)) {
    const [first] = path.split('/');
    if (STATIC.has(first) || (PRERENDERED.has(first) && first === path)) continue;
    if (!new RegExp(`^/${first}(/\\S*)? `, 'm').test(rules)) missing.add(first);
  }
  assert.deepEqual([...missing], []);
});

test('rewrites serve the shell at / and never cover the static skill x city pages', () => {
  // Pages strips .html, so a rewrite to /index.html answers 308 -> / instead of the page.
  assert.doesNotMatch(rules, /^\/\S+ \/index\.html 200/m);
  // Rules win over files: /jobs/* would serve the shell over dist/jobs/<skill>/<city>.html.
  assert.doesNotMatch(rules, /^\/jobs\/\*/m);
});

test('prerendered pages have no bare rewrite that would cover their built file', () => {
  for (const p of PRERENDERED) assert.doesNotMatch(rules, new RegExp(`^/${p} `, 'm'));
});
