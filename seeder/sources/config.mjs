// Config lookup shared by the JS side: config/<name> in the repo, overridden file by
// file from $SEEDER_CONFIG_DIR (same contract as fetcher/config.py), so a fixed rule
// can be dropped in without a code deploy and is picked up by the next process.
import { existsSync, readdirSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const REPO_CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '../config');
const dirs = () => [process.env.SEEDER_CONFIG_DIR, REPO_CONFIG].filter(Boolean);

/** Absolute path of config/<rel>, override dir first; throws when neither has it. */
export function configPath(rel) {
  for (const d of dirs()) if (existsSync(path.join(d, rel))) return path.join(d, rel);
  throw new Error(`config: ${rel} not found in ${dirs().join(' or ')}`);
}

export const readConfig = rel => JSON.parse(readFileSync(configPath(rel), 'utf8'));

/** Every *.json in config/<subdir>, by file name; an override file replaces the repo file of the same name. */
export function configFiles(subdir) {
  const out = new Map();
  for (const d of dirs().reverse()) {
    const dir = path.join(d, subdir);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) out.set(f, path.join(dir, f));
  }
  return out;
}
