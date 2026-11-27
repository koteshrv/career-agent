import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { Bell, Bookmark, ChevronDown, Loader2, UserRound, X } from 'lucide-react';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { cn } from '../lib/utils';
import { fetcher, type JobsResponse } from '../lib/api';
import { fetchCities, fetchExplore } from '../lib/statsApi';
import { countText, countUrl, pageFilters, profilePlace, terms } from '../lib/jobQuery';
import { CATEGORIES, EMPLOYMENT, INDUSTRIES, SENIORITY } from '../lib/searchFilters';
import { extractSectorFacetCounts, KNOWN_SECTORS, sectorLabel } from '../lib/sectorApi';
import { dropProfile, profileChips, profileOverridden, resetProfile } from '../lib/appliedFilters';
import { profileLadder } from '../lib/profileFilters';
import { COMPANY_TYPES } from '../lib/jobFacts';
import { countries, countryName } from '../lib/countries';
import { cityOptions, countryOptions } from '../lib/searchBar';
import { useOverview } from '../lib/useOverview';
import { appliedFilters, pendingChanges, WORKPLACE, DATES } from '../lib/appliedFilters';
import { useSearchDefaults, useStoredProfile } from '../lib/profileStorage';
import { yoeRange } from '../lib/yoeRange';
import type { SavedSearch } from '../lib/saas/client';
import { track } from '../lib/track';

export const ANYWHERE = '__any';
export { WORKPLACE, DATES };
const LPA = [3, 6, 10, 15, 25, 40].map((n) => ({ value: String(n), label: `₹${n}+ LPA` }));
const NOTICE = [{ value: '0', label: 'Immediate' }, ...[15, 30, 60, 90].map((n) => ({ value: String(n), label: `Up to ${n} days` }))];
const entries = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }));

const TOP = 5;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const SECTIONS = [
  ['role', 'Role & seniority'], ['location', 'Location'], ['work', 'Work type'], ['pay', 'Pay & notice'],
  ['skills', 'Must have skills'], ['company', 'Company'], ['posted', 'Posted date'], ['other', 'More options'],
] as const;

interface Props {
  open: boolean;
  onClose: () => void;
  /** The page's applied filters (URL params). */
  params: URLSearchParams;
  onApply: (next: URLSearchParams) => void;
  /** For you: the server ranks the list, so no pending count. */
  compact?: boolean;
  servedCountry?: string;
  servedSource?: 'request' | 'profile' | 'ip' | null;
  /** The country the page searches when the URL names none: the same one the results list uses. */
  implicitCountry?: string;
  saved?: SavedSearch[];
  canSave: boolean;
  onSave: (draft: URLSearchParams) => Promise<void>;
  onAlert: (draft: URLSearchParams) => Promise<void>;
  onDeleteSaved: (id: string) => void;
  fromSaved: (p: Record<string, string>) => URLSearchParams;
  signedIn: boolean;
}

/** Chip group: single choice (click again to clear) or a list stored comma-separated. */
function Chips({ options, value, onPick, counts, label }: { options: { value: string; label: string }[]; value: string[]; onPick: (v: string) => void; counts?: Record<string, number>; label: string }) {
  const [all, setAll] = useState(false);
  // Top 5 (by count when counts are known); selected values always stay visible.
  const ranked = counts && Object.keys(counts).length ? options.slice().sort((a, b) => (counts[b.value] ?? 0) - (counts[a.value] ?? 0)) : options;
  const fold = !all && ranked.length > TOP + 1;
  const shown = fold ? ranked.filter((o, i) => i < TOP || value.includes(o.value)) : ranked;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {shown.map((o) => {
        const on = value.includes(o.value);
        const n = counts?.[o.value];
        return (
          <button key={o.value} type="button" aria-pressed={on} onClick={() => onPick(o.value)}
            className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium cursor-pointer transition-colors',
              on ? 'border-foreground bg-foreground text-background' : 'border-border-strong bg-card text-foreground hover:bg-muted')}>
            {o.label}
            {n != null && <span className={cn('text-xs tabular-nums', on ? 'opacity-70' : 'text-muted-foreground')}>{n.toLocaleString('en-IN')}</span>}
          </button>
        );
      })}
      {fold && <button type="button" onClick={() => setAll(true)} className="inline-flex h-8 items-center px-2 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground cursor-pointer">Show more ({ranked.length - shown.length})</button>}
    </div>
  );
}

// Open on tablets and desktops; folded on phones, where the list would be very long.
const wide = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches;

function Section({ id, title, hint, className, children }: { id: string; title: string; hint?: string; className?: string; children: React.ReactNode }) {
  const [open] = useState(wide);
  return (
    <details open={open} id={`af-${id}`} className={cn('group scroll-mt-2 border-b border-border py-3 last:border-b-0', className)}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
        <h3 id={`af-h-${id}`} className="text-base font-semibold text-foreground">{title}</h3>
        <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
      <div className="mt-3 space-y-4 pb-2">{children}</div>
    </details>
  );
}
const Sub = ({ children }: { children: React.ReactNode }) => <p className="mb-2 text-sm font-medium text-muted-foreground">{children}</p>;

export function AllFiltersDialog({ open, onClose, params, onApply, compact, servedCountry, servedSource, implicitCountry = '', saved, canSave, onSave, onAlert, onDeleteSaved, fromSaved, signedIn }: Props) {
  const [draft, setDraft] = useState(params);
  const [skillInput, setSkillInput] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleId = 'af-title';
  const profile = useStoredProfile();
  const defaults = useSearchDefaults();
  const sections = SECTIONS;
  const [active, setActive] = useState<string>(sections[0][0]);

  // A fresh draft each time the modal opens.
  useEffect(() => {
    if (open) {
      const d = new URLSearchParams(params);
      setDraft(d); setSkillInput('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Focus trap, Esc, scroll lock, focus restore.
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab' && panel) {
        const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; prev?.focus?.(); };
  }, [open, onClose]);

  // Highlight the sidebar entry of the section in view.
  useEffect(() => {
    const root = bodyRef.current;
    if (!open || !root) return;
    const onScroll = () => {
      let cur: string = sections[0][0];
      for (const [id] of sections) { const el = root.querySelector<HTMLElement>(`#af-${id}`); if (el && el.offsetParent !== null && el.getBoundingClientRect().top - root.getBoundingClientRect().top <= 80) cur = id; }
      setActive(cur);
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => root.removeEventListener('scroll', onScroll);
  }, [open]);

  const set = (updates: Record<string, string | null>) => setDraft((d) => {
    const n = new URLSearchParams(d);
    for (const [k, v] of Object.entries(updates)) { if (v === null || v === '') n.delete(k); else n.set(k, v); }
    return n;
  });
  const g = (k: string) => draft.get(k) || '';
  const list = (k: string) => g(k).split(',').map((x) => x.trim()).filter(Boolean);
  const toggleList = (k: string, v: string) => { const cur = list(k); set({ [k]: (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]).join(',') || null }); };
  const pickOne = (k: string, v: string) => set({ [k]: g(k) === v ? null : v });

  // Facet counts: the index-wide snapshot (public, cached). Not scoped to the pending selection.
  const { data: explore } = useSWR(open ? 'explore-all' : null, () => fetchExplore(new URLSearchParams()), { revalidateOnFocus: false, shouldRetryOnError: false });
  const counts = (f: 'category' | 'seniority' | 'work_mode' | 'skill') => Object.fromEntries((explore?.facets?.[f] ?? []).map((r) => [r.key, r.count]));
  const sectorCounts = useMemo(() => {
    const items = extractSectorFacetCounts(explore?.facets);
    return Object.fromEntries(items.map((r) => [r.key, r.count]));
  }, [explore]);
  const sectorOptions = useMemo(() => {
    const apiSectors = extractSectorFacetCounts(explore?.facets);
    if (apiSectors.length > 0) {
      const seen = new Set(apiSectors.map((s) => s.key));
      const opts = apiSectors.map((s) => ({ value: s.key, label: sectorLabel(s.key) }));
      for (const val of list('sector')) {
        if (!seen.has(val)) {
          opts.push({ value: val, label: sectorLabel(val) });
        }
      }
      return opts;
    }
    const keys = [...new Set([...Object.keys(KNOWN_SECTORS), ...list('sector')])];
    return keys.map((k) => ({ value: k, label: sectorLabel(k) }));
  }, [explore, draft]);
  const topSkills = useMemo(() => (explore?.facets?.skill ?? []).slice(0, 14).map((r) => r.key), [explore]);

  // Pending count: the page's own request (same builder, lib/jobQuery.ts) with limit=1, after a pause, so the button and the
  // results header cannot differ. The draft's q is the box's text, kept as it is.
  const draftKey = useMemo(() => countUrl(pageFilters(draft, implicitCountry)), [draft, implicitCountry]);
  const [debounced, setDebounced] = useState(draftKey);
  useEffect(() => { const t = setTimeout(() => setDebounced(draftKey), 300); return () => clearTimeout(t); }, [draftKey]);
  const settled = debounced === draftKey;
  const { data: countData, error: countError } = useSWR<JobsResponse>(open && !compact ? debounced : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const total = countData?.total;
  const countPending = !compact && !countError && (!settled || countData === undefined);
  const countLabel = compact || countError || countPending || total == null ? null : countText(total, countData?.total_capped);
  const pending = pendingChanges(draft, params);

  const applied = appliedFilters(
    draft,
    servedCountry ? { country: servedCountry, name: countryName(servedCountry), source: servedSource ?? 'ip' } : undefined,
  );
  const activeCount = applied.length;
  // For you ranks by the profile whatever the filters say: show what it uses, read-only, so the list does not look unfiltered.
  const place = profilePlace(profile, defaults);
  const profileUsed = compact && signedIn ? profileChips(draft, { roles: defaults.roles, excludes: defaults.excludes, workMode: profile.workMode, country: implicitCountry || place.country, cities: place.cities }) : [];

  // "Apply my profile" (a button, never automatic): title words, place and work mode. Each rung's count is checked and the
  // first with results wins, so it never lands on 0. Skills are not used as filters.
  const [profileNote, setProfileNote] = useState('');
  const [applying, setApplying] = useState(false);
  const applyProfile = async () => {
    const ladder = profileLadder({ role: terms(defaults.roles)[0], country: place.country, cities: place.cities, workMode: profile.workMode });
    const draftWith = (u: Record<string, string | null>) => { const n = new URLSearchParams(draft); for (const [k, v] of Object.entries(u)) { if (v) n.set(k, v); else n.delete(k); } return n; };
    setApplying(true); setProfileNote('');
    let pick = ladder[ladder.length - 1];
    for (const rung of ladder) {
      const r = await fetcher(countUrl(pageFilters(draftWith(rung.updates), implicitCountry))).then((x) => x as JobsResponse).catch(() => null);
      if (!r || (r.total ?? 1) > 0) { pick = rung; break; } // no count to go by: keep the strictest that the API accepted
    }
    set(pick.updates);
    setProfileNote(pick.note);
    setApplying(false);
  };

  const scrollTo = (id: string) => {
    const el = bodyRef.current?.querySelector<HTMLElement>(`#af-${id}`);
    if (!el || !bodyRef.current) return;
    if (el instanceof HTMLDetailsElement) el.open = true;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bodyRef.current.scrollTo({ top: bodyRef.current.scrollTop + el.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top, behavior: reduce ? 'auto' : 'smooth' });
  };

  const apply = () => { track('search', { has_query: Boolean(draft.get('q')) }); const n = new URLSearchParams(draft); n.delete('job'); onApply(n); onClose(); };
  // Clears the filters; the words in the search box stay.
  const clear = () => setDraft(new URLSearchParams(g('q') ? { q: g('q') } : {}));
  const years = yoeRange(profile);
  const yMin = Number(g('yoe_min')), yMax = Number(g('yoe_max'));
  const yoeBad = g('yoe_min') !== '' && g('yoe_max') !== '' && yMin > yMax;
  const countryValue = g('country') || (g('anywhere') === '1' || !servedCountry ? ANYWHERE : servedCountry);
  // Countries and cities come from the live job data, most jobs first: the country list from the stats snapshot, the cities of
  // the chosen country from its facet (the same request and cache as the location menu). Anywhere lists the biggest cities overall.
  const { data: overview } = useOverview();
  const countryList = overview?.by_country?.length ? countryOptions(overview.by_country, countryName) : countries().map((c) => ({ ...c, count: 0 }));
  if (countryValue !== ANYWHERE && !countryList.some((c) => c.code === countryValue)) countryList.unshift({ code: countryValue, name: countryName(countryValue), count: 0 });
  const { data: cityData, error: cityError } = useSWR(open && countryValue !== ANYWHERE ? ['cities', countryValue] : null, () => fetchCities(countryValue), { revalidateOnFocus: false, shouldRetryOnError: false });
  const cityList = cityOptions(countryValue === ANYWHERE ? overview?.by_city : cityData, list('cities'));
  const addSkill = (s: string) => { const v = s.trim().toLowerCase(); if (v && !list('must_skills').includes(v)) toggleList('must_skills', v); setSkillInput(''); };

  if (!open) return null;
  const select = 'h-9 w-full max-w-xs rounded-xs border border-border-strong bg-card px-3 text-base text-foreground';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-6">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="relative flex outline-none h-full w-full flex-col overflow-hidden bg-card text-foreground sm:h-[min(820px,90dvh)] sm:max-w-5xl sm:rounded-md sm:border sm:border-border-strong sm:shadow-md">
        <header className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
          <h2 id={titleId} className="text-lg font-semibold">All filters</h2>
          <div className="ml-auto flex items-center gap-1">
            {signedIn && !compact && (
              <Button variant="ghost" size="sm" onClick={() => void applyProfile()} disabled={applying}><UserRound aria-hidden="true" />Apply my profile</Button>
            )}
            <IconButton label="Close" size="sm" onClick={onClose}><X /></IconButton>
          </div>
        </header>

        {profileNote && <p role="status" className="border-b border-border bg-muted/40 px-4 py-2 text-sm text-muted-foreground sm:px-5">{profileNote}</p>}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label="Filter groups" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2 sm:w-52 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r sm:px-3 sm:py-4">
            {sections.map(([id, title]) => (
              <button key={id} type="button" onClick={() => scrollTo(id)} aria-current={active === id ? 'true' : undefined}
                className={cn('shrink-0 whitespace-nowrap rounded-xs px-3 py-1.5 text-left text-sm font-medium cursor-pointer', id === 'other' && 'sm:hidden', active === id ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground')}>
                {title}
              </button>
            ))}
            <div className="hidden sm:block sm:mt-4 sm:border-t sm:border-border sm:pt-3">
              <p className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Saved</p>
              {!signedIn && <p className="px-3 text-xs text-muted-foreground">Sign in to save searches.</p>}
              {signedIn && !saved?.length && <p className="px-3 text-xs text-muted-foreground">None yet.</p>}
              <SavedList saved={saved} fromSaved={fromSaved} onPick={setDraft} onDelete={onDeleteSaved} />
              {signedIn && <Link to="/following" onClick={onClose} className="mt-1 block px-3 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">Following and alerts</Link>}
            </div>
          </nav>

          <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
            <section aria-labelledby="af-applied" className="mb-8 rounded-md border border-border bg-muted/40 p-4">
              <h3 id="af-applied" className="text-base font-semibold text-foreground">Active filters ({applied.length})</h3>
              {profileUsed.length > 0 && (
                <ul className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground" aria-label="From your profile">
                  <li>From your profile:</li>
                  {profileUsed.map((c) => (
                    <li key={c.key} className="inline-flex items-center gap-1 rounded-full border border-border py-1 pl-3 pr-1.5 text-foreground">
                      {c.label}
                      <button type="button" onClick={() => setDraft((d) => dropProfile(d, c.key))} aria-label={`Remove ${c.label} (from profile)`} className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"><X className="size-3.5" /></button>
                    </li>
                  ))}
                </ul>
              )}
              {compact && signedIn && profileOverridden(draft) && (
                <button type="button" onClick={() => setDraft((d) => resetProfile(d))} className="mt-2 text-sm text-foreground underline underline-offset-4 cursor-pointer">Reset to profile</button>
              )}
              {applied.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No filters. Every word you type must appear in the posting.</p> : (
                <ul className="mt-2 flex flex-wrap gap-2">
                  {applied.map((f) => (
                    <li key={f.id + f.label} className="inline-flex items-center gap-1 rounded-full bg-tint-blue py-1 pl-3 pr-1.5 text-sm font-medium text-foreground">
                      {f.label}
                      <button type="button" onClick={() => setDraft((d) => f.without(d))} aria-label={`Remove ${f.label}`} className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"><X className="size-3.5" /></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <Section id="role" title="Role & seniority">
              <div><Sub>Field</Sub><Chips label="Field" options={entries(CATEGORIES)} value={list('job_category')} onPick={(v) => toggleList('job_category', v)} counts={counts('category')} /></div>
              <div><Sub>Seniority</Sub><Chips label="Seniority" options={entries(SENIORITY)} value={list('seniority')} onPick={(v) => toggleList('seniority', v)} counts={counts('seniority')} /></div>
              <div>
                <Sub>Experience (years)</Sub>
                <div className="flex max-w-xs items-center gap-2">
                  <input type="number" min={0} step={0.5} aria-label="Minimum years" placeholder={years ? String(years.min) : 'Min'} value={g('yoe_min')} onChange={(e) => set({ yoe_min: e.target.value })} className={select + ' px-3 outline-none focus:border-foreground'} />
                  <span className="text-muted-foreground">to</span>
                  <input type="number" min={0} step={0.5} aria-label="Maximum years" placeholder={years ? String(years.max) : 'Max'} value={g('yoe_max')} onChange={(e) => set({ yoe_max: e.target.value })} className={select + ' px-3 outline-none focus:border-foreground'} />
                </div>
                {yoeBad ? <p role="alert" className="mt-1.5 text-xs text-destructive">Minimum years can't be higher than maximum years.</p> : years && <p className="mt-1.5 text-xs text-muted-foreground">Your range is {years.min} to {years.max} years (change it in Profile). Type a range here to filter by it.</p>}
              </div>
            </Section>

            <Section id="location" title="Location">
              <div>
                <Sub>Country</Sub>
                <select aria-label="Country" className={select} value={countryValue} onChange={(e) => (e.target.value === ANYWHERE ? set({ country: null, cities: null, anywhere: '1' }) : set({ country: e.target.value, cities: null, anywhere: null }))}>
                  <option value={ANYWHERE}>Anywhere</option>
                  {countryList.map((c) => <option key={c.code} value={c.code}>{c.count ? `${c.name} · ${c.count.toLocaleString('en-IN')}` : c.name}</option>)}
                </select>
                {!g('country') && g('anywhere') !== '1' && servedCountry && <p className="mt-1 text-xs text-muted-foreground">Pick another country, or Anywhere, to change it.</p>}
              </div>
              <div>
                <Sub>{countryValue === ANYWHERE ? 'Cities' : `Cities in ${countryName(countryValue)}`}</Sub>
                <Chips label="Cities" options={cityList.map((c) => ({ value: c.key, label: c.key }))} value={list('cities')} onPick={(v) => toggleList('cities', v)} counts={Object.fromEntries(cityList.filter((c) => c.count).map((c) => [c.key, c.count]))} />
                {countryValue !== ANYWHERE && !cityData?.length && (
                  <p role="status" className="mt-1 text-xs text-muted-foreground">{cityError ? 'Cities are not available right now. Type a city in the search box instead.' : cityData ? 'No cities listed.' : 'Loading cities'}</p>
                )}
              </div>
            </Section>

            <Section id="work" title="Work type">
              <div><Sub>Workplace</Sub><Chips label="Workplace" options={WORKPLACE.slice(1)} value={[g('workplace_type')]} onPick={(v) => pickOne('workplace_type', v)} counts={counts('work_mode')} /></div>
              <div><Sub>Employment type</Sub><Chips label="Employment type" options={entries(EMPLOYMENT)} value={[g('employment_type')]} onPick={(v) => pickOne('employment_type', v)} /></div>
              {sectorOptions.length > 0 && (
                <div><Sub>Sector</Sub><Chips label="Sector" options={sectorOptions} value={list('sector')} onPick={(v) => toggleList('sector', v)} counts={sectorCounts} /></div>
              )}
            </Section>

            <Section id="pay" title="Pay & notice" hint="Turn the switch below off to leave out postings that state no pay or notice.">
              <div>
                <Sub>Minimum pay</Sub>
                <div className="space-y-2.5">
                  <Chips label="Minimum pay" options={LPA} value={[g('salary_lpa_min')]} onPick={(v) => pickOne('salary_lpa_min', v)} />
                  <div className="flex items-center gap-2 max-w-xs">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-light text-muted-foreground">₹</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        aria-label="Minimum pay floor in LPA"
                        placeholder="Custom floor (LPA)"
                        value={g('salary_lpa_min')}
                        onChange={(e) => {
                          const val = e.target.value.trim();
                          set({ salary_lpa_min: val ? String(Math.max(0, parseInt(val, 10) || 0)) : null });
                        }}
                        className="h-8.5 w-full rounded-xs border border-border-strong bg-card pl-7 pr-12 text-sm font-normal outline-none focus:border-foreground [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-light text-muted-foreground">LPA</span>
                    </div>
                    {g('salary_lpa_min') && (
                      <button
                        type="button"
                        onClick={() => set({ salary_lpa_min: null })}
                        className="px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div><Sub>Notice period</Sub><Chips label="Notice period" options={NOTICE} value={[g('notice_max_days')]} onPick={(v) => pickOne('notice_max_days', v)} /></div>
              {(g('salary_lpa_min') || g('salary_lpa_max') || g('notice_max_days')) && (
                <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                  <input type="checkbox" checked={g('include_unstated') !== '0'} onChange={(e) => set({ include_unstated: e.target.checked ? null : '0' })} className="size-4 accent-foreground" />
                  Include jobs with no stated salary or notice
                </label>
              )}
            </Section>

            <Section id="skills" title="Must have skills" hint="Only jobs that list every skill you add here. Words you type in the search box must also all appear in the posting (title, company, description or skills).">
              <form onSubmit={(e) => { e.preventDefault(); addSkill(skillInput); }} className="flex max-w-sm gap-2">
                <input aria-label="Add a must-have skill" value={skillInput} onChange={(e) => setSkillInput(e.target.value)} placeholder="e.g. React, Kubernetes" className="h-9 min-w-0 flex-1 rounded-xs border border-border-strong bg-card px-3 text-base outline-none focus:border-foreground" />
                <Button type="submit" disabled={!skillInput.trim()}>Add</Button>
              </form>
              <Chips label="Must have skills" options={[...new Set([...list('must_skills'), ...topSkills])].map((s) => ({ value: s, label: s }))} value={list('must_skills')} onPick={(v) => toggleList('must_skills', v)} counts={counts('skill')} />
            </Section>

            <Section id="company" title="Company">
              <div>
                <Sub>Company name</Sub>
                <input aria-label="Company name" value={g('company')} onChange={(e) => set({ company: e.target.value })} placeholder="Only postings from this employer" className={select + ' px-3 outline-none focus:border-foreground'} />
              </div>
              <div><Sub>Company type</Sub><Chips label="Company type" options={entries(COMPANY_TYPES).filter((o) => o.value !== 'gcc')} value={[g('company_type')]} onPick={(v) => pickOne('company_type', v)} /></div>
              <div><Sub>Industry</Sub><Chips label="Industry" options={entries(INDUSTRIES)} value={list('industry')} onPick={(v) => toggleList('industry', v)} /></div>
            </Section>


            <Section id="posted" title="Posted date">
              <Chips label="Posted date" options={DATES.slice(1)} value={[g('date')]} onPick={(v) => pickOne('date', v)} />
            </Section>

            <Section id="other" title="More options" className="sm:hidden">
              <div className="sm:hidden">
                <Sub>Saved searches</Sub>
                {!signedIn && <p className="text-sm text-muted-foreground">Sign in to save searches.</p>}
                <SavedList saved={saved} fromSaved={fromSaved} onPick={setDraft} onDelete={onDeleteSaved} />
              </div>
            </Section>
          </div>
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <Button variant="ghost" onClick={clear} disabled={!draft.toString()}>Clear{activeCount ? ` (${activeCount})` : ''}</Button>
          {canSave && signedIn && draft.toString() && (
            <Button variant="secondary" onClick={() => void onSave(draft)}><Bookmark aria-hidden="true" /><span className="hidden sm:inline">Save this search</span><span className="sm:hidden">Save</span></Button>
          )}
          {canSave && signedIn && draft.toString() && (
            <Button variant="secondary" onClick={() => void onAlert(draft)}><Bell aria-hidden="true" /><span>Alert me</span></Button>
          )}
          {pending > 0 && <span role="status" className="ml-auto hidden text-sm text-muted-foreground sm:inline">{pending} {pending === 1 ? 'change' : 'changes'} not applied</span>}
          <Button variant="primary" size="lg" className={pending > 0 ? 'sm:ml-0 ml-auto' : 'ml-auto'} onClick={apply} disabled={yoeBad} aria-live="polite">
            {countPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {countLabel ? `Show ${countLabel} jobs` : 'Show jobs'}
          </Button>
        </footer>
      </div>
    </div>,
    document.body
  );
}

function SavedList({ saved, fromSaved, onPick, onDelete }: { saved?: SavedSearch[]; fromSaved: (p: Record<string, string>) => URLSearchParams; onPick: (p: URLSearchParams) => void; onDelete: (id: string) => void }) {
  if (!saved?.length) return null;
  return (
    <ul aria-label="Saved searches" className="space-y-0.5">
      {saved.map((sv) => {
        const name = sv.name || sv.params.q || sv.params.nl || 'Saved search';
        return (
          <li key={sv.id} className="flex items-center gap-1 rounded-xs px-3 py-1 text-sm hover:bg-muted/60">
            <button type="button" className="min-w-0 flex-1 truncate text-left font-medium text-primary-text hover:underline cursor-pointer" onClick={() => onPick(fromSaved(sv.params))}>{name}</button>
            <button type="button" aria-label={`Delete saved search ${name}`} className="rounded-sm p-1 text-muted-foreground hover:text-foreground cursor-pointer" onClick={() => onDelete(sv.id)}><X className="size-3.5" /></button>
          </li>
        );
      })}
    </ul>
  );
}
