import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { Check, ChevronDown, MapPin } from 'lucide-react';
import { fetchCities } from '../lib/statsApi';
import { useOverview } from '../lib/useOverview';
import { cityOptions, countryOptions, locationLabel } from '../lib/searchBar';
import { countryName } from '../lib/countries';
import { cn } from '../lib/utils';

const ANYWHERE = '';

/**
 * The place to search: a country, then that country's cities. Both lists come from the live job data (countries from the
 * stats snapshot, cities from the per-country facet), ordered by job count. A pick applies at once.
 */
export function LocationMenu({ params, country, onChange }: { params: URLSearchParams; country: string; onChange: (next: URLSearchParams) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const cities = (params.get('cities') || '').split(',').filter(Boolean);
  const remote = params.get('workplace_type') === 'remote';

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const { data: overview } = useOverview();
  const countryList = countryOptions(overview?.by_country, countryName);
  if (country && !countryList.some((c) => c.code === country)) countryList.unshift({ code: country, name: countryName(country), count: 0 });
  const { data: cityData, error } = useSWR(country ? ['cities', country] : null, () => fetchCities(country), { revalidateOnFocus: false, shouldRetryOnError: false });
  const cityList = cityOptions(cityData, cities);

  const apply = (updates: Record<string, string | null>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(updates)) { if (v) n.set(k, v); else n.delete(k); }
    n.delete('job');
    onChange(n);
  };
  const pickCountry = (code: string) => (code === ANYWHERE ? apply({ country: null, cities: null, anywhere: '1' }) : apply({ country: code, cities: null, anywhere: null }));
  const toggleCity = (c: string) => apply({ cities: (cities.includes(c) ? cities.filter((x) => x !== c) : [...cities, c]).join(',') || null });

  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-11 max-w-[9.5rem] items-center gap-1.5 rounded-md border border-border-strong bg-card px-3 text-sm font-medium text-foreground hover:bg-muted cursor-pointer min-[1280px]:h-9 sm:max-w-[12rem]"
      >
        <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{locationLabel(cities, country, countryName)}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      {open && (
        <div role="dialog" aria-label="Location" className="absolute left-0 top-full z-40 mt-2 w-[min(20rem,calc(100vw-2rem))] rounded-md border border-border-strong bg-card p-3 text-foreground shadow-md">
          <label className="block text-xs font-medium text-muted-foreground" htmlFor="loc-country">Country</label>
          <select
            id="loc-country"
            value={country}
            onChange={(e) => pickCountry(e.target.value)}
            className="mt-1 h-9 w-full rounded-xs border border-border-strong bg-card px-2 text-sm"
          >
            <option value={ANYWHERE}>Anywhere</option>
            {countryList.map((c) => <option key={c.code} value={c.code}>{c.count ? `${c.name} · ${c.count.toLocaleString('en-IN')}` : c.name}</option>)}
          </select>

          {country && (
            <>
              <p className="mb-1 mt-3 text-xs font-medium text-muted-foreground">Cities in {countryName(country)}, most jobs first</p>
              <ul className="max-h-64 overflow-y-auto" aria-label="Cities">
                <li>
                  <button type="button" aria-pressed={remote} onClick={() => apply({ workplace_type: remote ? null : 'remote' })} className="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-muted cursor-pointer">
                    <span className="flex size-4 shrink-0 items-center justify-center">{remote && <Check className="size-4" aria-hidden="true" />}</span>
                    <span className={cn('min-w-0 flex-1 truncate', remote && 'font-medium')}>Remote</span>
                  </button>
                </li>
                {cityList.map((c) => {
                  const on = cities.some((x) => x.toLowerCase() === c.key.toLowerCase());
                  return (
                    <li key={c.key}>
                      <button type="button" aria-pressed={on} onClick={() => toggleCity(c.key)} className="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-muted cursor-pointer">
                        <span className="flex size-4 shrink-0 items-center justify-center">{on && <Check className="size-4" aria-hidden="true" />}</span>
                        <span className={cn('min-w-0 flex-1 truncate', on && 'font-medium')}>{c.key}</span>
                        {c.count > 0 && <span className="text-xs tabular-nums text-muted-foreground">{c.count.toLocaleString('en-IN')}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {!cityData?.length && (
                <p role="status" className="px-2 py-1 text-sm text-muted-foreground">
                  {error ? 'Cities are not available right now. Type a city in the search box instead.' : cityData ? 'No cities listed.' : 'Loading cities'}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
