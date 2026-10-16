// Minimal harness for provider tests ported from career-ops (MIT), which use
// pass()/fail() counters instead of a framework. ROOT points at sources/ so
// `join(ROOT, 'providers/x.mjs')` resolves the same way it does upstream.
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'sources');

export function pass(msg) { console.log(`  ✅ ${msg}`); }
export function fail(msg) { console.log(`  ❌ ${msg}`); process.exitCode = 1; }
