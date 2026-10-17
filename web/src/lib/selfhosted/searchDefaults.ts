/**
 * The Profile search defaults, mirrored into the local backend's Settings, which is what the scraper and
 * the evaluator read (backend/services/common.py): target_roles, search_keywords and excludes are JSON
 * arrays in a string column; location_prefs is a JSON object whose `include` and `only` are
 * comma-separated strings (plus an optional scanDepth, kept as is).
 */
import { get, put } from './client';
import { readSearchDefaults, terms, writeSearchDefaults, type SearchDefaults } from '../jobQuery';

interface FilterSettings {
  target_roles?: string | null;
  search_keywords?: string | null;
  excludes?: string | null;
  location_prefs?: string | null;
}

const parse = <T>(raw: string | null | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const joined = (raw: string | null | undefined) => {
  const v = parse<unknown>(raw, []);
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '';
};

/** Backend values win where they are set (the wizard and resume upload write them there). */
export async function loadSearchDefaultsFromBackend(): Promise<SearchDefaults> {
  const s = await get<FilterSettings>('/api/settings');
  const d = readSearchDefaults();
  const prefs = parse<{ include?: string }>(s.location_prefs, {});
  const next: SearchDefaults = {
    roles: joined(s.target_roles) || d.roles,
    keywords: joined(s.search_keywords) || d.keywords,
    excludes: joined(s.excludes) || d.excludes,
    location: prefs.include || d.location,
  };
  writeSearchDefaults(next);
  return next;
}

export async function saveSearchDefaultsToBackend(d: SearchDefaults): Promise<void> {
  const s = await get<FilterSettings>('/api/settings');
  const prefs = parse<Record<string, unknown>>(s.location_prefs, {});
  await put('/api/settings', {
    target_roles: JSON.stringify(terms(d.roles)),
    search_keywords: JSON.stringify(terms(d.keywords)),
    excludes: JSON.stringify(terms(d.excludes)),
    // One location field: it is the include list; a hand-set `only` and scanDepth survive.
    location_prefs: JSON.stringify({ ...prefs, include: terms(d.location).join(', ') }),
  });
}
