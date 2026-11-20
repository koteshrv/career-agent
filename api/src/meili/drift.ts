/** Live Meilisearch settings against the constants in sync.ts. Pure. Only keys we set are compared; extra live keys are not drift. */
export interface SettingsDrift { setting: string; expected: unknown; actual: unknown }

/** Attributes whose order matters (ranking precedence); the other arrays are sets. */
const ORDERED = new Set(['searchableAttributes', 'rankingRules']);

const same = (setting: string, exp: unknown, act: unknown): boolean => {
  if (Array.isArray(exp)) {
    if (!Array.isArray(act) || act.length !== exp.length) return false;
    if (ORDERED.has(setting)) return exp.every((v, i) => v === act[i]);
    const a = new Set(act.map(String));
    return exp.every((v) => a.has(String(v)));
  }
  if (exp && typeof exp === 'object') {
    if (!act || typeof act !== 'object') return false;
    return Object.entries(exp).every(([k, v]) => same(`${setting}.${k}`, v, (act as Record<string, unknown>)[k]));
  }
  return exp === act;
};

export function diffMeiliSettings(live: Record<string, unknown>, desired: Record<string, unknown>): SettingsDrift[] {
  return Object.entries(desired)
    .filter(([k, v]) => !same(k, v, live[k]))
    .map(([setting, expected]) => ({ setting, expected, actual: live[setting] ?? null }));
}
