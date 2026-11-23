import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { Search, X, SlidersHorizontal, RefreshCw, Building2, Briefcase, Wrench } from 'lucide-react';
import { AllFiltersDialog } from './AllFiltersDialog';
import { LocationMenu } from './LocationMenu';
import { appliedFilters } from '../lib/appliedFilters';
import { countryName } from '../lib/countries';
import { cn } from '../lib/utils';
import { detectSearchHints, type SearchHint } from '../lib/nlquery';
import { splitQueryPills, joinQueryPills } from '../lib/jobQuery';
import { fitChips } from '../lib/searchBar';
import { paramsFromSaved, savedParamsFromUrl } from '../lib/savedSearch';
import { isSearchUnavailableError } from '../lib/feedRetry';
import { useAuth } from '../context/AuthContext';
import { ApiError, getFeatures, parseSearchQuery, saas } from '../lib/saas/client';
import { useSearchAlerts } from '../lib/saas/hooks';
import { LIMIT_MESSAGES } from '../lib/alerts';
import { useToast } from './ui/toast';
import { Button } from './ui/button';
import { track } from '../lib/track';
import { cleanSuggestions, exactCompany, moveActive, pillType, rememberPill, suggestionQuery, suggestUrl, SUGGEST_DEBOUNCE_MS, type PillType, type Suggestion } from '../lib/suggest';
import { fetcher } from '../lib/api';

const KIND = { company: [Building2, 'Company'], title: [Briefcase, 'Job title'], skill: [Wrench, 'Skill'], keyword: [Search, 'Keyword'] } as const;
/** The pill's type, as an icon with a name for screen readers and hover. */
function KindIcon({ type }: { type: PillType }) {
  const [Icon, name] = KIND[type];
  return <span role="img" aria-label={name} title={name} className="inline-flex shrink-0"><Icon className="size-3 text-muted-foreground" aria-hidden="true" /></span>;
}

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
  /** Search error state (503 search_unavailable) */
  searchError?: unknown;
  isAutoRetrying?: boolean;
  isRetrying?: boolean;
  retriesExhausted?: boolean;
  onRetry?: () => void;
}

/**
 * Location menu, one search box and the Filters button. Free text stays words; typed query is sent as q exactly as typed.
 * Structured hints (place, experience, remote) are offered as optional suggestions to click, never auto-applied.
 */
export function JobsToolbar({
  action,
  note,
  compact,
  servedCountry,
  servedSource,
  implicitCountry,
  filtersOpen: controlledFiltersOpen,
  onFiltersOpenChange,
  searchError,
  isAutoRetrying = false,
  isRetrying = false,
  retriesExhausted = false,
  onRetry,
}: JobsToolbarProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryParam = searchParams.get('q') || '';
  const queryPills = useMemo(() => splitQueryPills(queryParam), [queryParam]);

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
  // Every applied filter is listed in the Filters dialog; the box shows the ones the location menu does not already say.
  const implied = servedCountry ? { country: servedCountry, name: countryName(servedCountry), source: servedSource ?? 'ip' } : undefined;
  const applied = appliedFilters(searchParams, implied);
  const chips = applied.filter((f) => f.id !== 'country' && f.id !== 'anywhere' && !f.id.startsWith('cities:'));
  const country = searchParams.get('country') || (searchParams.get('anywhere') === '1' ? '' : servedCountry || implicitCountry || '');
  // How many chips fit: the box's width in characters, measured.
  const [budget, setBudget] = useState(30);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const el = formRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBudget(Math.max(0, (el.clientWidth - 170) / 7)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const queryPillsChars = useMemo(() => queryPills.reduce((sum, p) => sum + p.length + 5, 0), [queryPills]);
  const effectiveBudget = Math.max(0, budget - queryPillsChars);
  const { shown, hidden } = fitChips(chips, effectiveBudget);
  const removeChip = (f: (typeof chips)[number]) => {
    const next = f.without(searchParams);
    next.delete('job');
    setSearchParams(next, { replace: true });
  };
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Type-ahead: names from /v1/jobs/suggest, fetched after a pause in typing; a failure just shows no list.
  const listId = useId();
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  useEffect(() => {
    const t = setTimeout(() => setTyped(input), SUGGEST_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [input]);
  const { data: suggestData, error: suggestError } = useSWR(open ? suggestUrl(typed, searchParams.get('country') || servedCountry || undefined) : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false, keepPreviousData: true, dedupingInterval: 60_000 });
  const options = input.trim() ? cleanSuggestions(suggestData) : [];
  const listOpen = open && options.length > 0;
  // One quiet line when the type-ahead request failed (typing and Enter still work).
  const suggestDown = open && Boolean(suggestError) && input.trim().length >= 2;
  const activeId = listOpen && active >= 0 && active < options.length ? `${listId}-${active}` : undefined;

  const removeQueryPill = (idx: number) => {
    const nextPills = queryPills.filter((_, i) => i !== idx);
    const next = new URLSearchParams(searchParams);
    const serialized = joinQueryPills(nextPills);
    if (serialized) next.set('q', serialized); else next.delete('q');
    next.delete('job');
    setSearchParams(next, { replace: true });
    inputRef.current?.focus();
  };

  /**
   * Enter: the words in the box turn into pills and are sent to the API as `q`.
   * Multi-word phrases like 'azure apim' stay as one pill unless separated by commas.
   * Free text is never split into skill filters or auto-applied keyword chips.
   */
  const commit = (text = input) => {
    const raw = text.trim();
    const company = exactCompany(raw, options);
    if (company) {
      // Enter on a company's exact name filters by that employer instead of adding a keyword.
      const next = new URLSearchParams(searchParams);
      next.set('company', company);
      next.delete('job');
      setInput('');
      setSearchParams(next, { replace: true });
    } else if (raw) {
      const newPills = splitQueryPills(raw);
      if (newPills.length > 0) {
        const nextPills = [...queryPills];
        for (const pill of newPills) {
          if (!nextPills.includes(pill)) nextPills.push(pill);
        }
        const next = new URLSearchParams(searchParams);
        const serialized = joinQueryPills(nextPills);
        if (serialized) next.set('q', serialized); else next.delete('q');
        track('search', { has_query: Boolean(serialized) });
        next.delete('job');
        setInput('');
        setSearchParams(next, { replace: true });
      }
    }
    inputRef.current?.blur();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val.includes(',')) {
      // Find if comma is outside quotes
      let inQuotes = false;
      let lastCommaIndex = -1;
      for (let i = 0; i < val.length; i++) {
        if (val[i] === '"') inQuotes = !inQuotes;
        else if (val[i] === ',' && !inQuotes) lastCommaIndex = i;
      }
      if (lastCommaIndex !== -1) {
        const before = val.slice(0, lastCommaIndex);
        const after = val.slice(lastCommaIndex + 1);
        const newPills = splitQueryPills(before);
        if (newPills.length > 0) {
          const nextPills = [...queryPills];
          for (const pill of newPills) {
            if (!nextPills.includes(pill)) nextPills.push(pill);
          }
          const next = new URLSearchParams(searchParams);
          const serialized = joinQueryPills(nextPills);
          if (serialized) next.set('q', serialized); else next.delete('q');
          track('search', { has_query: Boolean(serialized) });
          next.delete('job');
          setSearchParams(next, { replace: true });
        }
        setInput(after);
        return;
      }
    }
    setInput(val);
    setOpen(true);
    setActive(-1);
  };

  const pick = (o: Suggestion) => {
    setOpen(false);
    setActive(-1);
    if (o.type === 'company') {
      // A company is a filter of its own (exact employer), not a keyword that also matches descriptions.
      const next = new URLSearchParams(searchParams);
      next.set('company', o.text);
      next.delete('job');
      setInput('');
      setSearchParams(next, { replace: true });
      inputRef.current?.blur();
      return;
    }
    rememberPill(suggestionQuery(o.text), o.type);
    commit(suggestionQuery(o.text));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (options.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActive(moveActive(active, options.length, e.key));
    } else if (e.key === 'Escape' && listOpen) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    } else if (e.key === 'Enter' && listOpen && active >= 0 && active < options.length) {
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      setOpen(false);
      commit();
      inputRef.current?.blur();
    } else if (e.key === 'Backspace' && !input && queryPills.length > 0) {
      removeQueryPill(queryPills.length - 1);
    }
  };

  const hints = useMemo(() => {
    return detectSearchHints(queryParam, searchParams);
  }, [queryParam, searchParams]);

  const applyHint = (hint: SearchHint) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(hint.updates)) {
      const old = next.get(k);
      next.set(k, k === 'cities' ? [...new Set([...(old ? old.split(',') : []), ...v.split(',')])].join(',') : v);
    }
    if (hint.cleanQ) {
      next.set('q', hint.cleanQ);
      setInput('');
    } else {
      next.delete('q');
      setInput('');
    }
    next.delete('job');
    track('search', { has_query: Boolean(hint.cleanQ) });
    setSearchParams(next, { replace: true });
  };

  // "Search as filters": a free AI call that turns a sentence into filters. Offered only for sentence-like text and while the owner has it on.
  const { data: features } = useSWR('features', getFeatures, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [parsing, setParsing] = useState(false);
  const sentence = (input.trim() || queryParam).trim();
  const canParse = features?.nl_search === true && sentence.split(/\s+/).length >= 3 && sentence.length <= 300;
  const searchAsFilters = async () => {
    setParsing(true);
    try {
      const r = await parseSearchQuery(sentence);
      const next = new URLSearchParams(searchParams);
      for (const [k, v] of Object.entries(r.params)) next.set(k, v);
      if (r.q) next.set('q', r.q); else next.delete('q');
      next.delete('job');
      setInput('');
      track('search', { has_query: Boolean(r.q), ai: true });
      setSearchParams(next, { replace: true });
    } catch (e) {
      toast(e instanceof ApiError && e.status === 429 ? 'Too many searches just now. Try the suggestions, or wait a few minutes.' : 'Could not read that as filters. Try the suggestions instead.', 'error');
    } finally {
      setParsing(false);
    }
  };

  const isSearchUnavailable = isSearchUnavailableError(searchError);


  const savable = Boolean(session) && !compact && !savedError;
  const saveSearch = async (sp: URLSearchParams) => {
    const { name, base, filters, label } = savedParamsFromUrl(sp);
    if (country && !base.country) base.country = country; // the country in effect when the URL names none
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
    if (country && !base.country) base.country = country;
    try {
      await saas().createSearchAlert(name, { ...base, ...filters });
      await mutateAlerts();
      toast('Alert created. See it under Following.', 'success');
    } catch (e) {
      toast(e instanceof ApiError && e.code === 'limit_reached' ? LIMIT_MESSAGES.alert : 'Could not create the alert.', 'error');
    }
  };
  const deleteSaved = async (id: string) => { await saas().deleteSearch(id).catch(() => toast('Could not delete it.', 'error')); void mutateSaved(); };

  // From 1280px the search row moves into the header's slot (Header.tsx); below that it stays here. Same element, so
  // one input and one state either way.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const sync = () => setSlot(mq.matches ? document.getElementById('header-search') : null);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const filterCount = chips.length;
  const hasItems = chips.length > 0 || queryPills.length > 0;
  const searchForm = (
    <div className="relative flex min-w-0 flex-1">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
          commit();
          inputRef.current?.blur();
        }}
        onClick={() => inputRef.current?.focus()}
        ref={formRef}
        className={cn(
          'flex min-h-11 min-w-0 flex-1 overflow-hidden items-center gap-1.5 min-[1280px]:min-h-9 rounded-md border border-border-strong bg-card px-3 cursor-text transition-colors',
          'focus-within:border-foreground focus-within:ring-2 focus-within:ring-foreground/10'
        )}
      >
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {shown.map((f) => (
          <span key={f.id + f.label} className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-muted pl-2 pr-0.5 text-xs font-medium text-foreground">
            {f.id === 'company' && <KindIcon type="company" />}
            <span className="max-w-[9rem] truncate">{f.label}</span>
            <button type="button" onClick={(e) => { e.stopPropagation(); removeChip(f); }} aria-label={`Remove ${f.label}`} className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground cursor-pointer">
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        {hidden > 0 && (
          <button type="button" onClick={(e) => { e.stopPropagation(); setFiltersOpen(true); }} aria-label={`${hidden} more filters. Open all filters`} className="inline-flex h-6 shrink-0 items-center rounded-full bg-muted px-2 text-xs font-medium text-foreground hover:bg-foreground/10 cursor-pointer">
            +{hidden}
          </button>
        )}
        {queryPills.map((pill, idx) => (
          <span key={`pill-${idx}-${pill}`} className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-muted pl-2 pr-0.5 text-xs font-medium text-foreground">
            <KindIcon type={pillType(pill)} />
            <span className="max-w-[12rem] truncate">{pill}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeQueryPill(idx);
              }}
              aria-label={`Remove ${pill}`}
              className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground cursor-pointer"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          aria-label="Search jobs. Press Enter to search."
          placeholder={hasItems ? 'Search jobs' : 'Search jobs, e.g. java'}
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => setOpen(true)}
          onBlur={() => { setOpen(false); setActive(-1); }}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          className={cn('min-w-[6ch] flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/80 [&::-webkit-search-cancel-button]:hidden', hasItems && 'max-sm:placeholder:text-transparent')}
        />
        {input.trim() && (
          <span className="hidden sm:inline min-[1280px]:hidden shrink-0 text-xs text-muted-foreground" aria-hidden="true">
            Press <kbd className="rounded-xs border border-border-strong bg-muted px-1 font-sans">Enter</kbd> to search
          </span>
        )}
        {(queryPills.length > 0 || input) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setInput('');
              const next = new URLSearchParams(searchParams);
              next.delete('q');
              next.delete('job');
              setSearchParams(next, { replace: true });
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="inline-flex rounded-sm p-1 text-muted-foreground hover:text-foreground cursor-pointer max-sm:-mr-3 max-sm:size-11 max-sm:items-center max-sm:justify-center"
          >
            <X className="size-4" />
          </button>
        )}
      </form>
      <ul
        id={listId}
        role="listbox"
        aria-label="Suggestions"
        hidden={!listOpen}
        className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-auto rounded-md border border-border-strong bg-card py-1 shadow-md"
      >
        {listOpen && options.map((o, i) => (
          <li
            key={`${o.type}-${o.text}`}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            // mousedown would blur the box (closing the list) before the click lands
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(o)}
            onMouseMove={() => setActive(i)}
            className={cn('flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm', i === active ? 'bg-muted text-foreground' : 'text-foreground')}
          >
            <span className="min-w-0 truncate">{o.text}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{KIND[o.type][1]}</span>
          </li>
        ))}
      </ul>
      {suggestDown && !listOpen && <p role="status" className="absolute inset-x-0 top-full z-30 mt-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-md">Suggestions unavailable</p>}
      <span role="status" aria-live="polite" className="sr-only">{listOpen ? `${options.length} suggestions` : ''}</span>
    </div>
  );

  const searchNoticeOrHints = (
    <>
      {isSearchUnavailable && (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between rounded-md border border-border bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground",
            slot ? "xl:absolute xl:top-full xl:left-0 xl:right-0 xl:mt-1.5 xl:z-40 xl:bg-card xl:border-border-strong xl:shadow-md" : "mt-2"
          )}
        >
          <span className="flex items-center gap-1.5">
            <RefreshCw className={cn("size-3 shrink-0", (isAutoRetrying || isRetrying) && "animate-spin")} />
            {retriesExhausted ? 'Search is busy. Please try again.' : 'Search is busy, retrying...'}
          </span>
          {onRetry && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              onClick={onRetry}
              disabled={isRetrying}
            >
              Retry
            </Button>
          )}
        </div>
      )}

      {!isSearchUnavailable && canParse && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <button type="button" onClick={searchAsFilters} disabled={parsing}
            className="inline-flex h-6 max-sm:h-10 items-center rounded-full border border-border-strong bg-card px-2.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer transition-colors disabled:opacity-60">
            {parsing ? 'Reading…' : 'Search as filters'}
          </button>
          <span>Free. Turns your sentence into filters you can remove.</span>
        </div>
      )}

      {!isSearchUnavailable && hints.length > 0 && (
        <div
          role="region"
          aria-label="Filter suggestions"
          className={cn(
            "flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground",
            slot ? "xl:absolute xl:top-full xl:left-0 xl:right-0 xl:mt-1.5 xl:z-40 xl:bg-card xl:border xl:border-border xl:rounded-md xl:p-2 xl:shadow-md" : "mt-2"
          )}
        >
          <span>Suggestion:</span>
          {hints.map((hint) => (
            <button
              key={hint.id}
              type="button"
              onClick={() => applyHint(hint)}
              className="inline-flex h-6 max-sm:h-10 items-center gap-1 rounded-full border border-border-strong bg-card px-2.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer transition-colors"
            >
              {hint.label}
            </button>
          ))}
        </div>
      )}
    </>
  );

  const searchRow = (
    <div className="relative w-full">
      <div className="flex w-full items-center gap-2">
        <LocationMenu params={searchParams} country={country} onChange={(next) => setSearchParams(next, { replace: true })} />
        {searchForm}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={filterCount ? `Filters, ${filterCount} applied` : 'Filters'}
          onClick={() => setFiltersOpen(true)}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xs border border-foreground px-3 text-sm font-medium text-foreground hover:bg-muted cursor-pointer min-[1280px]:h-9"
        >
          <SlidersHorizontal className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Filters</span>
          {filterCount > 0 && <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-foreground px-1.5 text-xs leading-5 text-background">{filterCount}</span>}
        </button>
      </div>
      {searchNoticeOrHints}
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
        onApply={(next) => setSearchParams(next, { replace: true })}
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
