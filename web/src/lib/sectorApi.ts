/**
 * Assumed API types and response shapes for sector filtering and landing stats.
 *
 * Backend contract (in progress by parallel API agent):
 * - Jobs have a `sector` slug ('government', 'banking', etc.; data-driven).
 * - Search/feed accepts query param `sector` (comma-separated slugs).
 * - The filter facets/counts response will include per-sector counts.
 * - The landing stats response will include counts for government and banking jobs.
 *
 * All assumed API field names and extraction logic are isolated here so they
 * can be adjusted in one place once the API implementation lands.
 */

export interface SectorFacetCount {
  key: string;
  count: number;
}

export interface SectorLandingStats {
  government?: number;
  banking?: number;
}

/** Human-readable fallback labels for known sector slugs; new/unlisted slugs get formatted cleanly. */
export const KNOWN_SECTORS: Record<string, string> = {
  government: 'Government',
  banking: 'Banking',
  insurance: 'Insurance',
  pharma: 'Pharma',
  defence: 'Defence',
  healthcare: 'Healthcare',
  education: 'Education',
};

export const sectorLabel = (slug: string): string =>
  KNOWN_SECTORS[slug] ?? (slug ? slug.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : slug);

/**
 * Assumed field names on the filter facets/counts API response (Explore / facets):
 * Primary assumed field: `facets.sector`
 * Fallback assumed field: `facets.by_sector`
 */
export function extractSectorFacetCounts(
  facets?: Record<string, SectorFacetCount[] | undefined> | null
): SectorFacetCount[] {
  if (!facets) return [];
  const list = facets.sector ?? facets.by_sector;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is SectorFacetCount =>
      Boolean(item) && typeof item.key === 'string' && typeof item.count === 'number'
  );
}

/**
 * Assumed field names on the landing stats API response (Overview):
 * 1. `overview.by_sector`: Array<{ key: string, count: number }>
 * 2. Direct counts: `overview.government_jobs`, `overview.banking_jobs`
 * 3. Grouped counts: `overview.sectors.government`, `overview.sectors.banking`
 * 4. Fallback: `overview.sector`
 */
export function extractSectorLandingStats(
  overview?: Record<string, unknown> | null
): SectorLandingStats {
  if (!overview) return {};

  let government: number | undefined;
  let banking: number | undefined;

  // Pattern 1: by_sector array (consistent with by_category, by_city, etc.)
  const bySector = overview.by_sector ?? overview.sector;
  if (Array.isArray(bySector)) {
    for (const item of bySector as SectorFacetCount[]) {
      if (item && typeof item.key === 'string' && typeof item.count === 'number') {
        if (item.key === 'government') government = item.count;
        if (item.key === 'banking') banking = item.count;
      }
    }
  }

  // Pattern 2: direct field names on overview
  if (government === undefined && typeof overview.government_jobs === 'number') {
    government = overview.government_jobs;
  }
  if (banking === undefined && typeof overview.banking_jobs === 'number') {
    banking = overview.banking_jobs;
  }

  // Pattern 3: nested sectors object
  if (overview.sectors && typeof overview.sectors === 'object') {
    const s = overview.sectors as Record<string, unknown>;
    if (government === undefined && typeof s.government === 'number') {
      government = s.government;
    }
    if (banking === undefined && typeof s.banking === 'number') {
      banking = s.banking;
    }
  }

  return {
    government: government !== undefined && government >= 0 ? government : undefined,
    banking: banking !== undefined && banking >= 0 ? banking : undefined,
  };
}
