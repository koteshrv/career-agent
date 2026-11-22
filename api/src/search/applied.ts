/**
 * The `applied` object of GET /v1/jobs and /v1/jobs/default: what the server actually filtered by, so a client can show
 * "India (from your profile)" and offer to drop it. Pure. Empty/undefined filters are left out.
 */
export interface Applied {
  /** Effective filters after parsing (`nl=`, explicit params, implied country). */
  filters: Record<string, unknown>;
  /** Effective country codes joined by comma; null when none applies. */
  country: string | null;
  /** Where the country came from: the request, the saved profile, or the visitor's IP. */
  country_source: 'request' | 'profile' | 'ip' | null;
  /** True when the country was not asked for in the request (profile or ip), so `anywhere=1` removes it. */
  implicit_country: boolean;
  max_depth: number;
  /** Params and values the server did not apply (unknown names, unknown vocabulary values, parsed-but-noop `nl=` filters). */
  dropped_filters: string[];
}

const present = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0) && v !== false;

export function buildApplied(
  filters: Record<string, unknown>,
  country: string | null,
  countrySource: Applied['country_source'],
  maxDepth: number,
  dropped: string[] = [],
): Applied {
  return {
    filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => present(v))),
    country,
    country_source: countrySource,
    implicit_country: countrySource === 'profile' || countrySource === 'ip',
    max_depth: maxDepth,
    dropped_filters: dropped,
  };
}
