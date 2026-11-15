import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// public/404.html switches off Cloudflare Pages' SPA fallback, so every client route needs a rule in public/_redirects.
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const rules = readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8');
// Built to real files by scripts/build-content.mjs, so they need no rule.
const STATIC = new Set(['privacy', 'terms', 'refund', 'shipping', 'contact', 'about', 'methodology', 'help', 'blog', 'compare']);

test('every App.tsx route is served by a _redirects rule or a static page', () => {
  const missing = new Set<string>();
  for (const [, path] of app.matchAll(/<Route path="\/([^"]+)"/g)) {
    const [first] = path.split('/');
    if (STATIC.has(first)) continue;
    if (!new RegExp(`^/${first}(/\\*)? `, 'm').test(rules)) missing.add(first);
  }
  assert.deepEqual([...missing], []);
});

test('rewrites serve the shell at / and never cover the static skill x city pages', () => {
  // Pages strips .html, so a rewrite to /index.html answers 308 -> / instead of the page.
  assert.doesNotMatch(rules, /^\/\S+ \/index\.html 200/m);
  // Rules win over files: /jobs/* would serve the shell over dist/jobs/<skill>/<city>.html.
  assert.doesNotMatch(rules, /^\/jobs\/\*/m);
});
