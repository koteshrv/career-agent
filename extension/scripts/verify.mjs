#!/usr/bin/env node
// Compares an installed extension folder with a release's SHA256SUMS.
//   node scripts/verify.mjs <installed extension folder> <SHA256SUMS>
// Chrome adds _metadata/ when it installs an extension; that is ignored. Exit 0 = every file matches.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [dir, sums] = process.argv.slice(2);
if (!dir || !sums) {
  console.error('usage: verify.mjs <extension folder> <SHA256SUMS>');
  process.exit(2);
}
const walk = (d, base = '') => readdirSync(d).flatMap((n) => {
  const rel = base ? `${base}/${n}` : n;
  return statSync(join(d, n)).isDirectory() ? walk(join(d, n), rel) : [rel];
});
const want = new Map(readFileSync(sums, 'utf8').trim().split('\n').map((l) => { const [h, f] = l.split(/\s+/); return [f, h]; }));
const have = walk(dir).filter((f) => !f.startsWith('_metadata/'));
let bad = 0;
for (const f of have) {
  const h = createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
  if (want.get(f) !== h) { console.log(`${want.has(f) ? 'DIFFERS' : 'EXTRA  '} ${f}`); bad++; }
}
for (const f of want.keys()) if (!have.includes(f)) { console.log(`MISSING ${f}`); bad++; }
console.log(bad ? `${bad} file(s) do not match` : `OK: ${have.length} files match`);
process.exit(bad ? 1 : 0);
