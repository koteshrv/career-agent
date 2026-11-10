import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { Search, X, SlidersHorizontal } from 'lucide-react';
import { AllFiltersDialog } from './AllFiltersDialog';
import { appliedFilters } from '../lib/appliedFilters';
import { useBlockedCompanies } from '../lib/blockedCompanies';
import { countryName } from '../lib/countries';
import { cn } from '../lib/utils';
import { detectBox } from '../lib/nlquery';
import { filtersToParams } from '../lib/searchFilters';
import { paramsFromSaved, savedParamsFromUrl } from '../lib/savedSearch';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { useSearchAlerts } from '../lib/saas/hooks';
import { LIMIT_MESSAGES } from '../lib/alerts';
import { useToast } from './ui/toast';

interface JobsToolbarProps {
  resultSummary: React.ReactNode;
  /** Rendered beside the summary, e.g. a batch action. */
  action?: React.ReactNode;
  /** Rendered under the filters, e.g. which search defaults are in play. */
  note?: React.ReactNode;
  /** For you: no companies link. */
  compact?: boolean;
  /** The country the API applied when the request named none (response `country`). */
  servedCountry?: string;
  /** Why the API chose that country: the request, the profile, or the visitor's IP. */
  servedSource?: 'request' | 'profile' | 'ip' | null;
  /** The country the page searches when the URL names none (the same one the results list uses, so the dialog's count matches it). */
  implicitCountry?: string;
  /** Filters the API accepted but does not apply yet (response `parsed.ignored`). */
  ignored?: string[];
  /** Whether the filters dialog is open (controlled). */
  filtersOpen?: boolean;
  /** Callback when the filters dialog open state changes. */
  onFiltersOpenChange?: (open: boolean) => void;
}

/** One search box (free text; only place, experience and remote words become filters) and the Filters button. Owned by the Jobs page. */
export function JobsToolbar({ action, note, compact, servedCountry, servedSource, implicitCountry, filtersOpen: controlledFiltersOpen, onFiltersOpenChange }: JobsToolbarProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  // Older links carry comma terms; the box shows them as plain words.
  const queryParam = (searchParams.get('q') || '').replace(/[,\s]+/g, ' ').trim();

  const { session } = useAuth();
  const toast = useToast();
  const [internalFiltersOpen, setInternalFiltersOpen] = useState(false);
  const isFiltersOpen = controlledFiltersOpen !== undefined ? controlledFiltersOpen : internalFiltersOpen;
  const setFiltersOpen = (open: boolean) => {
    if (onFiltersOpenChange) onFiltersOpenChange(open);
    else setInternalFiltersOpen(open);
  };
  const { mutate: mutateAlerts } = useSearchAlerts();
  const { data: saved, error: savedError, mutate: mutateSaved } = useSWR(session && !compact ? 'saved-searches' : null, () => saas().listSearches(), { revalidateOnFocus: false, shouldRetryOnError: false });
  const [blockedCompanies] = useBlockedCompanies();
  // Applied filters (detected country included) are only counted on the Filters button and listed in its dialog.
  const implied = servedCountry ? { country: servedCountry, name: countryName(servedCountry), source: servedSource ?? 'ip' } : undefined;
  const applied = appliedFilters(searchParams, implied, { blockedCompanies });
  const [input, setInput] = useState(queryParam);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setInput(queryParam), [queryParam]);

  /**
   * Enter: the words in the box are the search. Only a place, experience and "remote" are taken out of them and become
   * removable filters (shown under the box); every other word stays in the box and is ranked, never required.
   */
  const commit = () => {
    const found = detectBox(input.trim());
    const q = found.text.replace(/[,\s]+/g, ' ').trim();
    const next = new URLSearchParams(searchParams);
    // A new place adds to the cities already chosen; the other filters replace their old value.
    for (const [k, v] of Object.entries(filtersToParams(found.filters))) {
      const old = next.get(k);
      next.set(k, k === 'cities' ? [...new Set([...(old ? old.split(',') : []), ...v.split(',')])].join(',') : v);
    }
    if (found.filters.country) next.delete('anywhere');
    if (q) next.set('q', q); else next.delete('q');
    next.delete('job');
    setInput(q);
    setSearchParams(next);
  };


  const savable = Boolean(session) && !compact && !savedError;
  const saveSearch = async (sp: URLSearchParams) => {
    const { name, base, filters, label } = savedParamsFromUrl(sp);
    try {
      // An API that does not take the filter params yet (400) gets them as the older, lossy `nl` text.
      await saas().saveSearch(name, { ...base, ...filters }).catch((e) => {
        if (!(e instanceof ApiError && e.status === 400 && Object.keys(filters).length)) throw e;
        return saas().saveSearch(name, { ...base, ...(label ? { nl: label } : {}) });
      });
      await mutateSaved();
      toast('Search saved', 'success');
    } catch (e) {
      toast(e instanceof ApiError && e.status === 409 ? 'You can save up to 20 searches. Delete one first.' : 'Could not save this search.', 'error');
    }
  };
  const createAlert = async (sp: URLSearchParams) => {
    const { name, base, filters } = savedParamsFromUrl(sp);
    try {
      await saas().createSearchAlert(name, { ...base, ...filters });
      await mutateAlerts();
      toast('Alert created. See it under Following.', 'success');
    } catch (e) {
      toast(e instanceof ApiError && e.code === 'limit_reached' ? LIMIT_MESSAGES.alert : 'Could not create the alert.', 'error');
    }
  };
  const deleteSaved = async (id: string) => { await saas().deleteSearch(id).catch(() => toast('Could not delete it.', 'error')); void mutateSaved(); };

  // From 1100px the one search form moves into the header's slot (Header.tsx); below that it stays here. Same element, so
  // one input and one state either way.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1100px)');
    const sync = () => setSlot(mq.matches ? document.getElementById('header-search') : null);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const filterCount = applied.length;
  const searchForm = (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
        onClick={() => inputRef.current?.focus()}
        className={cn(
          'flex min-h-11 min-w-0 flex-1 items-center gap-2 min-[1100px]:min-h-9 rounded-md border border-border-strong bg-card px-3.5 cursor-text transition-colors',
          'focus-within:border-foreground focus-within:ring-2 focus-within:ring-foreground/10'
        )}
      >
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          aria-label="Search jobs. Words like a city, years of experience or remote become filters. Press Enter to search."
          placeholder='Search jobs, e.g. "azure apim pune 3 years remote"'
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/80 [&::-webkit-search-cancel-button]:hidden"
        />
        {input.trim() !== queryParam && (
          <span className="hidden sm:inline shrink-0 text-xs text-muted-foreground" aria-hidden="true">
            Press <kbd className="rounded-xs border border-border-strong bg-muted px-1 font-sans">Enter</kbd> to search
          </span>
        )}
        {input && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setInput('');
              const next = new URLSearchParams(searchParams);
              next.delete('q');
              next.delete('job');
              setSearchParams(next);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="rounded-sm p-1 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X className="size-4" />
          </button>
        )}
      </form>
  );

  const searchRow = (
    // In the header the Filters button hangs off the search's right edge, so the input itself stays on the centre axis.
    <div className={cn('flex w-full items-center gap-2', slot && 'relative')}>
      {searchForm}
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setFiltersOpen(true)}
        className={cn('inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xs border border-foreground px-3 text-sm font-medium text-foreground hover:bg-muted cursor-pointer', slot && 'absolute left-full top-0 ml-2')}
      >
        <SlidersHorizontal className="size-3.5" aria-hidden="true" />
        Filters
        {filterCount > 0 && <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-foreground px-1.5 text-[11px] leading-5 text-background">{filterCount}</span>}
      </button>
    </div>
  );

  return (
    <div className="shrink-0 space-y-3">
      {slot ? createPortal(searchRow, slot) : searchRow}

      {action && <div className="flex items-center justify-end gap-3 text-xs text-muted-foreground">{action}</div>}
      <AllFiltersDialog
        open={isFiltersOpen}
        onClose={() => setFiltersOpen(false)}
        params={searchParams}
        onApply={setSearchParams}
        compact={compact}
        servedCountry={servedCountry}
        servedSource={servedSource}
        implicitCountry={implicitCountry}
        saved={saved?.searches}
        canSave={savable}
        onSave={saveSearch}
        onAlert={createAlert}
        onDeleteSaved={deleteSaved}
        fromSaved={paramsFromSaved}
        signedIn={Boolean(session) && !compact}
      />
      {note}
    </div>
  );
}
