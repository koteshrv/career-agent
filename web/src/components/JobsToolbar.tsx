import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import { Bookmark, Search, X, Globe, Building2, Calendar, RotateCcw, MapPin, Briefcase, SlidersHorizontal, Wallet, Clock, Tag, Landmark } from 'lucide-react';
import { DropdownSelect } from './DropdownSelect';
import { fetcher, type CountriesResponse } from '../lib/api';
import { cn } from '../lib/utils';
import { parseQuery } from '../lib/nlquery';
import { CATEGORIES, FILTER_KEYS, chipsFromParams, filtersToParams, removeChip } from '../lib/searchFilters';
import { COMPANY_TYPES } from '../lib/jobFacts';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { useToast } from './ui/toast';

const DAYS_TO_DATE: Record<string, string> = { '1': '24h', '7': 'week', '30': 'month' };
/** A saved search's API params back into this page's URL params. Filters are stored as their own params; a search saved
 * before that carries them as `nl` text, which is parsed again. */
function paramsFromSaved(p: Record<string, string>): URLSearchParams {
  const n = new URLSearchParams();
  if (p.q) n.set('q', p.q);
  if (p.company) n.set('company', p.company);
  if (p.country) n.set('country', p.country);
  if (p.workplace_type) n.set('workplace_type', p.workplace_type);
  if (DAYS_TO_DATE[p.posted_within_days]) n.set('date', DAYS_TO_DATE[p.posted_within_days]);
  for (const k of FILTER_KEYS) if (p[k] != null && p[k] !== '') n.set(k, String(p[k]));
  if (String(p.include_hidden) === '1' || String(p.include_hidden) === 'true') n.set('hidden', '1');
  if (String(p.anywhere) === '1' || String(p.anywhere) === 'true') n.set('anywhere', '1');
  if (p.nl) {
    const parsed = parseQuery(p.nl);
    for (const [k, v] of Object.entries(filtersToParams(parsed.filters))) n.set(k, v);
    if (parsed.text) n.set('q', [n.get('q'), parsed.text].filter(Boolean).join(', '));
  }
  return n;
}

const ANYWHERE = '__any';
const CITIES = ['Bengaluru', 'Hyderabad', 'Pune', 'Mumbai', 'Chennai', 'Delhi', 'Gurugram', 'Noida', 'Kolkata', 'Ahmedabad', 'Kochi', 'Coimbatore', 'Jaipur', 'Indore', 'Chandigarh', 'Thiruvananthapuram', 'Nagpur', 'Bhubaneswar'];
// value is "min-max" in years; either side may be empty.
const EXPERIENCE = [
  { value: '', label: 'Any experience' }, { value: '0-1', label: 'Fresher (0–1 yrs)' }, { value: '1-3', label: '1–3 yrs' },
  { value: '3-5', label: '3–5 yrs' }, { value: '5-8', label: '5–8 yrs' }, { value: '8-', label: '8+ yrs' },
];
const LPA = [{ value: '', label: 'Any pay' }, ...[3, 6, 10, 15, 25, 40].map((n) => ({ value: String(n), label: `₹${n}+ LPA` }))];
const NOTICE = [{ value: '', label: 'Any notice' }, { value: '0', label: 'Immediate joiners' }, ...[15, 30, 60, 90].map((n) => ({ value: String(n), label: `Up to ${n} days` }))];
const CATEGORY_OPTIONS = [{ value: '', label: 'Any field' }, ...Object.entries(CATEGORIES).map(([value, label]) => ({ value, label }))];
const COMPANY_OPTIONS = [{ value: '', label: 'Any company type' }, ...Object.entries(COMPANY_TYPES).map(([value, label]) => ({ value, label }))];


const WORKPLACE = [
  { value: '', label: 'Any workplace' },
  { value: 'remote', label: 'Remote' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'onsite', label: 'Onsite' },
];
const DATES = [
  { value: '', label: 'Any time' },
  { value: '24h', label: 'Past 24 hours' },
  { value: 'week', label: 'Past week' },
  { value: 'month', label: 'Past month' },
];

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
  countrySource?: 'request' | 'profile' | 'ip';
  /** Filters the API accepted but does not apply yet (response `parsed.ignored`). */
  ignored?: string[];
}

/** Search with keyword chips plus three filters, owned by the Jobs page. */
export function JobsToolbar({ resultSummary, action, note, compact, servedCountry, countrySource, ignored }: JobsToolbarProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryParam = searchParams.get('q') || '';
  const countryParam = searchParams.get('country') || '';
  const workplaceParam = searchParams.get('workplace_type') || '';
  const dateParam = searchParams.get('date') || '';
  const companyParam = searchParams.get('company') || '';
  const keywords = useMemo(() => queryParam.split(',').map((k) => k.trim()).filter(Boolean), [queryParam]);

  const { session } = useAuth();
  const toast = useToast();
  const [savedOpen, setSavedOpen] = useState(false);
  const { data: saved, error: savedError, mutate: mutateSaved } = useSWR(session && !compact ? 'saved-searches' : null, () => saas().listSearches(), { revalidateOnFocus: false, shouldRetryOnError: false });
  const hiddenOn = searchParams.get('hidden') === '1';
  const anywhere = searchParams.get('anywhere') === '1';
  const filterChips = useMemo(() => chipsFromParams(searchParams), [searchParams]);
  const yoe = `${searchParams.get('yoe_min') ?? ''}-${searchParams.get('yoe_max') ?? ''}`;
  const [more, setMore] = useState(false);
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setInput(''), [queryParam]);

  const update = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(updates)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    next.delete('job');
    setSearchParams(next);
  };
  const applyKeywords = (next: string[]) => update({ q: next.join(', ') || null });
  /** Enter: a sentence like "java pune 3-5 yrs 20 lpa" becomes filter chips plus the leftover words as a keyword. */
  const commit = () => {
    const t = input.trim();
    setInput('');
    if (!t) return;
    const parsed = parseQuery(t);
    if (!parsed.explain.length) {
      if (!keywords.includes(t)) applyKeywords([...keywords, t]);
      return;
    }
    const next = new URLSearchParams(searchParams);
    // New chips replace the same kind of old ones, except cities and skills, which accumulate.
    for (const [k, v] of Object.entries(filtersToParams(parsed.filters))) {
      const old = next.get(k);
      next.set(k, k === 'cities' || k === 'skills' ? [...new Set([...(old ? old.split(',') : []), ...v.split(',')])].join(',') : v);
    }
    if (parsed.filters.country) next.delete('anywhere');
    if (parsed.text && !keywords.includes(parsed.text)) next.set('q', [...keywords, parsed.text].join(', '));
    next.delete('job');
    setSearchParams(next);
  };

  const { data: countriesData } = useSWR<CountriesResponse>('/v1/countries', fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const countryOptions = useMemo(() => [{ value: ANYWHERE, label: 'Anywhere' }, ...(countriesData?.countries || []).map((c) => ({ value: c.code, label: c.name }))], [countriesData]);

  const activeCount = [countryParam, workplaceParam, dateParam, companyParam].filter(Boolean).length + keywords.length + filterChips.length + (hiddenOn ? 1 : 0) + (anywhere ? 1 : 0);
  // India is the default: the API's own pick when it names one, else Anywhere (what an API without the default returns).
  const countryValue = countryParam || (anywhere || !servedCountry ? ANYWHERE : servedCountry);
  const setRange = (k: 'yoe' | 'lpa', v: string) => (k === 'yoe' ? update({ yoe_min: v.split('-')[0] || null, yoe_max: v.split('-')[1] || null }) : update({ salary_lpa_min: v || null }));
  const savable = Boolean(session) && !compact && !savedError && (keywords.length > 0 || filterChips.length > 0 || Boolean(companyParam || countryParam || workplaceParam || dateParam));
  const saveSearch = async () => {
    const days = ({ '24h': '1', week: '7', month: '30' } as Record<string, string>)[dateParam];
    const label = filterChips.map((c) => c.label).join(' ');
    const base: Record<string, string> = {
      ...(keywords.length ? { q: keywords.join(', ') } : {}), ...(companyParam ? { company: companyParam } : {}), ...(countryParam ? { country: countryParam } : {}),
      ...(workplaceParam ? { workplace_type: workplaceParam } : {}), ...(days ? { posted_within_days: days } : {}),
    };
    const filters: Record<string, string> = Object.fromEntries(FILTER_KEYS.flatMap((k) => (searchParams.get(k) ? [[k, searchParams.get(k)!]] : [])));
    if (hiddenOn) filters.include_hidden = '1';
    if (anywhere) filters.anywhere = '1';
    const name = keywords.join(', ') || label || undefined;
    try {
      // An API that does not take the filter params yet (400) gets them as the older, lossy `nl` text.
      await saas().saveSearch(name, { ...base, ...filters }).catch((e) => {
        if (!(e instanceof ApiError && e.status === 400 && Object.keys(filters).length)) throw e;
        return saas().saveSearch(name, { ...base, ...(label ? { nl: label } : {}) });
      });
      await mutateSaved();
      setSavedOpen(true);
      toast('Search saved', 'success');
    } catch (e) {
      toast(e instanceof ApiError && e.status === 409 ? 'You can save up to 20 searches. Delete one first.' : 'Could not save this search.', 'error');
    }
  };
  const addCity = (c: string) => c && update({ cities: [...new Set([...(searchParams.get('cities') || '').split(',').filter(Boolean), c])].join(',') });

  return (
    <div className="shrink-0 space-y-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
        onClick={() => inputRef.current?.focus()}
        className={cn(
          'flex min-h-11 items-center gap-2 rounded-md border border-border-strong bg-card px-3.5 cursor-text transition-colors',
          'focus-within:border-foreground focus-within:ring-2 focus-within:ring-foreground/10'
        )}
      >
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="flex flex-1 flex-wrap items-center gap-1.5 py-1.5 min-w-0">
          {companyParam && (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-tint-blue pl-3 pr-1.5 text-sm font-medium text-foreground" title="Only postings from this employer">
              <Building2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="max-w-[180px] truncate">{companyParam}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  update({ company: null });
                }}
                aria-label={`Stop filtering by ${companyParam}`}
                className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            </span>
          )}
          {filterChips.map((c) => (
            <span key={c.keys + c.label} className={cn('inline-flex h-7 items-center gap-1 rounded-full pl-3 pr-1.5 text-sm font-medium', c.keys.split(',').some((k) => ignored?.includes(k)) ? 'bg-muted text-muted-foreground' : 'bg-tint-blue text-foreground')} title={c.keys.split(',').some((k) => ignored?.includes(k)) ? 'The server does not apply this filter yet (available soon). Loaded results are filtered where the posting states it.' : undefined}>
              <span className="max-w-[180px] truncate">{c.label}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const next = removeChip(searchParams, c.keys);
                  next.delete('job');
                  setSearchParams(next);
                }}
                aria-label={`Remove filter ${c.label}`}
                className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
          {keywords.map((kw, idx) => (
            <span key={`${kw}-${idx}`} className="inline-flex h-7 items-center gap-1 rounded-full bg-muted pl-3 pr-1.5 text-sm font-medium text-foreground">
              <span className="max-w-[160px] truncate">{kw}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  applyKeywords(keywords.filter((_, i) => i !== idx));
                  inputRef.current?.focus();
                }}
                aria-label={`Remove ${kw}`}
                className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            aria-label="Describe the job you want, for example: react developer pune 3-5 yrs 20 lpa. Press Enter to search."
            placeholder={keywords.length || filterChips.length ? 'Add another keyword or filter' : 'Try "react developer pune 3-5 yrs 20 lpa remote"'}
            value={input}
            onChange={(e) => {
              const v = e.target.value;
              if (v.includes(',')) {
                const parts = v.split(',');
                const terms = parts.slice(0, -1).map((t) => t.trim()).filter((t) => t && !keywords.includes(t));
                if (terms.length) applyKeywords([...keywords, ...terms]);
                setInput(parts[parts.length - 1]);
              } else setInput(v);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && !input && keywords.length) applyKeywords(keywords.slice(0, -1));
            }}
            className="min-w-[140px] flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/80 [&::-webkit-search-cancel-button]:hidden"
          />
        </div>
        {input.trim() && (
          <span className="hidden sm:inline shrink-0 text-xs text-muted-foreground" aria-hidden="true">
            Press <kbd className="rounded-xs border border-border-strong bg-muted px-1 font-sans">Enter</kbd> to search
          </span>
        )}
        {(keywords.length > 0 || filterChips.length > 0 || input) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setInput('');
              const next = new URLSearchParams(searchParams);
              ['q', ...FILTER_KEYS].forEach((k) => next.delete(k));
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

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <DropdownSelect icon={<Globe />} value={countryValue} onChange={(v) => update(v === ANYWHERE ? { country: null, anywhere: '1' } : { country: v, anywhere: null })} options={countryOptions} placeholder="Anywhere" ariaLabel="Country" searchable />
          {!countryParam && !anywhere && servedCountry && countrySource && countrySource !== 'request' && (
            <span className="text-xs text-muted-foreground" aria-live="polite">{countrySource === 'ip' ? 'detected from your location' : 'from your profile'} · change</span>
          )}
          <DropdownSelect icon={<MapPin />} value="" onChange={addCity} options={[{ value: '', label: 'Add city' }, ...CITIES.map((c) => ({ value: c, label: c }))]} placeholder="Add city" ariaLabel="City" searchable />
          <DropdownSelect icon={<Building2 />} value={workplaceParam} onChange={(v) => update({ workplace_type: v || null })} options={WORKPLACE} placeholder="Any workplace" ariaLabel="Workplace" />
          <DropdownSelect icon={<Calendar />} value={dateParam} onChange={(v) => update({ date: v || null })} options={DATES} placeholder="Any time" ariaLabel="Date posted" />
          {savable && (
            <button type="button" onClick={saveSearch} className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xs border border-border-strong px-3 text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer">
              <Bookmark className="size-3.5" aria-hidden="true" />
              Save this search
            </button>
          )}
          {saved && saved.searches.length > 0 && (
            <button type="button" aria-expanded={savedOpen} onClick={() => setSavedOpen((o) => !o)} className="inline-flex h-9 items-center whitespace-nowrap rounded-xs px-3 text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer">
              Saved ({saved.searches.length})
            </button>
          )}
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore((m) => !m)}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xs border border-border-strong px-3 text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            More filters
          </button>
          {activeCount > 0 && (
            <button type="button" onClick={() => setSearchParams(new URLSearchParams())} className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xs px-3 text-sm font-medium text-muted-foreground hover:text-foreground cursor-pointer">
              <RotateCcw className="size-3.5" />
              Reset
            </button>
          )}
        </div>
        <div className="ml-auto flex items-center gap-3 text-sm text-muted-foreground">
          <span aria-live="polite">{resultSummary}</span>
          {action}
          {!compact && (
            <Link to="/portals" className="font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground whitespace-nowrap">
              <span className="sm:hidden">Companies</span>
              <span className="hidden sm:inline">Companies we index</span>
            </Link>
          )}
        </div>
      </div>
      {savedOpen && saved && saved.searches.length > 0 && (
        <ul className="rounded-md border border-border bg-card" aria-label="Saved searches">
          {saved.searches.map((sv) => (
            <li key={sv.id} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0">
              <button type="button" className="min-w-0 truncate text-left font-medium text-primary-text hover:underline cursor-pointer" onClick={() => { setSearchParams(paramsFromSaved(sv.params)); setSavedOpen(false); }}>
                {sv.name || sv.params.q || sv.params.nl || 'Saved search'}
              </button>
              <button type="button" aria-label={`Delete saved search ${sv.name || sv.params.q || ''}`} className="rounded-sm p-1 text-muted-foreground hover:text-foreground cursor-pointer" onClick={async () => { await saas().deleteSearch(sv.id).catch(() => toast('Could not delete it.', 'error')); void mutateSaved(); }}>
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="More filters">
          <DropdownSelect icon={<Briefcase />} value={yoe === '-' ? '' : yoe} onChange={(v) => setRange('yoe', v)} options={EXPERIENCE} placeholder="Any experience" ariaLabel="Experience" />
          <DropdownSelect icon={<Wallet />} value={searchParams.get('salary_lpa_min') || ''} onChange={(v) => setRange('lpa', v)} options={LPA} placeholder="Any pay" ariaLabel="Minimum pay in LPA" />
          <DropdownSelect icon={<Clock />} value={searchParams.get('notice_max_days') || ''} onChange={(v) => update({ notice_max_days: v || null })} options={NOTICE} placeholder="Any notice" ariaLabel="Notice period" />
          <DropdownSelect icon={<Tag />} value={searchParams.get('job_category') || ''} onChange={(v) => update({ job_category: v || null })} options={CATEGORY_OPTIONS} placeholder="Any field" ariaLabel="Job category" searchable />
          <DropdownSelect icon={<Landmark />} value={searchParams.get('company_type') || ''} onChange={(v) => update({ company_type: v || null })} options={COMPANY_OPTIONS} placeholder="Any company type" ariaLabel="Company type" />
          <label className="inline-flex h-9 cursor-pointer items-center gap-2 text-sm text-muted-foreground" title="Staffing agencies, suspected scams and ghost jobs are hidden unless you ask for them">
            <input type="checkbox" checked={hiddenOn} onChange={(e) => update({ hidden: e.target.checked ? '1' : null })} className="size-4 accent-[var(--color-primary)]" />
            Show hidden jobs
          </label>
        </div>
      )}
      {note}
    </div>
  );
}
