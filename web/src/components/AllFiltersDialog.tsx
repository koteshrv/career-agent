import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { Bell, Bookmark, UserRound, X } from 'lucide-react';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { cn } from '../lib/utils';
import { fetcher, type JobsResponse } from '../lib/api';
import { fetchExplore } from '../lib/statsApi';
import { countText, countUrl, pageFilters, profilePlace, terms } from '../lib/jobQuery';
import { CATEGORIES, EMPLOYMENT, SENIORITY } from '../lib/searchFilters';
import { profileLadder } from '../lib/profileFilters';
import { COMPANY_TYPES } from '../lib/jobFacts';
import { countries, countryName } from '../lib/countries';
import { cityOptions, countryOptions } from '../lib/searchBar';
import { useOverview } from '../lib/useOverview';
import { appliedFilters, WORKPLACE, DATES } from '../lib/appliedFilters';
import { useSearchDefaults, useStoredProfile } from '../lib/profileStorage';
import { useBlockedCompanies } from '../lib/blockedCompanies';
import type { SavedSearch } from '../lib/saas/client';

export const ANYWHERE = '__any';
export { WORKPLACE, DATES };
// value is "min-max" in years; either side may be empty.
const EXPERIENCE = [{ value: '0-1', label: 'Fresher (0–1)' }, { value: '1-3', label: '1–3 yrs' }, { value: '3-5', label: '3–5 yrs' }, { value: '5-8', label: '5–8 yrs' }, { value: '8-', label: '8+ yrs' }];
const LPA = [3, 6, 10, 15, 25, 40].map((n) => ({ value: String(n), label: `₹${n}+ LPA` }));
const NOTICE = [{ value: '0', label: 'Immediate' }, ...[15, 30, 60, 90].map((n) => ({ value: String(n), label: `Up to ${n} days` }))];
const entries = (o: Record<string, string>) => Object.entries(o).map(([value, label]) => ({ value, label }));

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
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = value.includes(o.value);
        const n = counts?.[o.value];
        return (
          <button key={o.value} type="button" aria-pressed={on} onClick={() => onPick(o.value)}
            className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium cursor-pointer transition-colors',
              on ? 'border-foreground bg-foreground text-background' : 'border-border-strong bg-card text-foreground hover:bg-muted')}>
            {o.label}
            {n != null && <span className={cn('text-xs tabular-nums', on ? 'opacity-70' : 'text-muted-foreground')}>{n.toLocaleString()}</span>}
          </button>
        );
      })}
    </div>
  );
}

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section id={`af-${id}`} aria-labelledby={`af-h-${id}`} className="scroll-mt-2 border-b border-border py-5 first:pt-0 last:border-b-0">
      <h3 id={`af-h-${id}`} className="text-base font-semibold text-foreground">{title}</h3>
      {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}
const Sub = ({ children }: { children: React.ReactNode }) => <p className="mb-2 text-sm font-medium text-muted-foreground">{children}</p>;

export function AllFiltersDialog({ open, onClose, params, onApply, compact, servedCountry, servedSource, implicitCountry = '', saved, canSave, onSave, onAlert, onDeleteSaved, fromSaved, signedIn }: Props) {
  const [draft, setDraft] = useState(params);
  const [skillInput, setSkillInput] = useState('');
  const [active, setActive] = useState<string>(SECTIONS[0][0]);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const titleId = 'af-title';
  const profile = useStoredProfile();
  const defaults = useSearchDefaults();
  const [blockedCompanies, { addBlockedCompany, removeBlockedCompany }] = useBlockedCompanies();
  const [blockedInput, setBlockedInput] = useState('');

  // A fresh draft each time the modal opens.
  useEffect(() => {
    if (open) { setDraft(new URLSearchParams(params)); setSkillInput(''); setBlockedInput(''); }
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
      let cur: string = SECTIONS[0][0];
      for (const [id] of SECTIONS) { const el = root.querySelector<HTMLElement>(`#af-${id}`); if (el && el.getBoundingClientRect().top - root.getBoundingClientRect().top <= 80) cur = id; }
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
  const list = (k: string) => g(k).split(',').filter(Boolean);
  const toggleList = (k: string, v: string) => { const cur = list(k); set({ [k]: (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]).join(',') || null }); };
  const pickOne = (k: string, v: string) => set({ [k]: g(k) === v ? null : v });

  // Facet counts: the index-wide snapshot (public, cached). Not scoped to the pending selection.
  const { data: explore } = useSWR(open ? 'explore-all' : null, () => fetchExplore(new URLSearchParams()), { revalidateOnFocus: false, shouldRetryOnError: false });
  const counts = (f: 'category' | 'seniority' | 'work_mode' | 'skill') => Object.fromEntries((explore?.facets?.[f] ?? []).map((r) => [r.key, r.count]));
  const topSkills = useMemo(() => (explore?.facets?.skill ?? []).slice(0, 14).map((r) => r.key), [explore]);

  // Pending count: the page's own request (same builder, lib/jobQuery.ts) with limit=1, after a pause, so the button and the
  // results header cannot differ. The draft's q is the box's text, kept as it is.
  const draftKey = useMemo(() => countUrl(pageFilters(draft, implicitCountry)), [draft, implicitCountry]);
  const [debounced, setDebounced] = useState(draftKey);
  useEffect(() => { const t = setTimeout(() => setDebounced(draftKey), 500); return () => clearTimeout(t); }, [draftKey]);
  const settled = debounced === draftKey;
  const { data: countData, error: countError } = useSWR<JobsResponse>(open && !compact ? debounced : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const total = countData?.total;
  const countLabel = compact ? null : countError ? null : !settled || (countData === undefined) ? '…' : total == null ? null : countText(total, countData?.total_capped);

  const applied = appliedFilters(
    draft,
    servedCountry ? { country: servedCountry, name: countryName(servedCountry), source: servedSource ?? 'ip' } : undefined,
    { blockedCompanies, onRemoveBlockedCompany: removeBlockedCompany }
  );
  const activeCount = applied.length;

  // "Apply my profile" (a button, never automatic): title words, place and work mode. Each rung's count is checked and the
  // first with results wins, so it never lands on 0. Skills are not used as filters.
  const [profileNote, setProfileNote] = useState('');
  const [applying, setApplying] = useState(false);
  const applyProfile = async () => {
    const place = profilePlace(profile, defaults);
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
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bodyRef.current.scrollTo({ top: bodyRef.current.scrollTop + el.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top, behavior: reduce ? 'auto' : 'smooth' });
  };

  const apply = () => { const n = new URLSearchParams(draft); n.delete('job'); onApply(n); onClose(); };
  // Clears the filters; the words in the search box stay.
  const clear = () => setDraft(new URLSearchParams(g('q') ? { q: g('q') } : {}));
  const yoe = g('yoe_min') || g('yoe_max') ? `${g('yoe_min')}-${g('yoe_max')}` : '';
  const countryValue = g('country') || (g('anywhere') === '1' || !servedCountry ? ANYWHERE : servedCountry);
  // Countries and cities come from the live job data, most jobs first: the country list from the stats snapshot, the cities of
  // the chosen country from its facet (the same request and cache as the location menu). Anywhere lists the biggest cities overall.
  const { data: overview } = useOverview();
  const countryList = overview?.by_country?.length ? countryOptions(overview.by_country, countryName) : countries().map((c) => ({ ...c, count: 0 }));
  if (countryValue !== ANYWHERE && !countryList.some((c) => c.code === countryValue)) countryList.unshift({ code: countryValue, name: countryName(countryValue), count: 0 });
  const { data: cityFacet, error: cityError } = useSWR(open && countryValue !== ANYWHERE ? ['explore-city', countryValue] : null, () => fetchExplore(new URLSearchParams({ country: countryValue })), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    refreshInterval: (d) => (d?.degraded || !d?.facets ? 3000 : 0),
  });
  const cityList = cityOptions(countryValue === ANYWHERE ? overview?.by_city : cityFacet?.facets?.city, list('cities'));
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
            {SECTIONS.map(([id, title]) => (
              <button key={id} type="button" onClick={() => scrollTo(id)} aria-current={active === id ? 'true' : undefined}
                className={cn('shrink-0 whitespace-nowrap rounded-xs px-3 py-1.5 text-left text-sm font-medium cursor-pointer', active === id ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground')}>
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
              <h3 id="af-applied" className="text-base font-semibold text-foreground">Applied ({applied.length})</h3>
              {applied.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No filters. Your search words rank the results.</p> : (
                <ul className="mt-2 flex flex-wrap gap-2">
                  {applied.map((f) => (
                    <li key={f.id + f.label} className="inline-flex items-center gap-1 rounded-full bg-tint-blue py-1 pl-3 pr-1.5 text-sm font-medium text-foreground">
                      {f.label}
                      <button type="button" onClick={() => (f.onRemove ? f.onRemove() : setDraft((d) => f.without(d)))} aria-label={`Remove ${f.label}`} className="rounded-full p-0.5 hover:bg-foreground/10 cursor-pointer"><X className="size-3.5" /></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <Section id="role" title="Role & seniority">
              <div><Sub>Field</Sub><Chips label="Field" options={entries(CATEGORIES)} value={[g('job_category')]} onPick={(v) => pickOne('job_category', v)} counts={counts('category')} /></div>
              <div><Sub>Seniority</Sub><Chips label="Seniority" options={entries(SENIORITY)} value={[g('seniority')]} onPick={(v) => pickOne('seniority', v)} counts={counts('seniority')} /></div>
              <div><Sub>Experience</Sub><Chips label="Experience" options={EXPERIENCE} value={[yoe]} onPick={(v) => (yoe === v ? set({ yoe_min: null, yoe_max: null }) : set({ yoe_min: v.split('-')[0] || null, yoe_max: v.split('-')[1] || null }))} /></div>
            </Section>

            <Section id="location" title="Location">
              <div>
                <Sub>Country</Sub>
                <select aria-label="Country" className={select} value={countryValue} onChange={(e) => (e.target.value === ANYWHERE ? set({ country: null, cities: null, anywhere: '1' }) : set({ country: e.target.value, cities: null, anywhere: null }))}>
                  <option value={ANYWHERE}>Anywhere</option>
                  {countryList.map((c) => <option key={c.code} value={c.code}>{c.count ? `${c.name} · ${c.count.toLocaleString()}` : c.name}</option>)}
                </select>
                {!g('country') && g('anywhere') !== '1' && servedCountry && <p className="mt-1 text-xs text-muted-foreground">Pick another country, or Anywhere, to change it.</p>}
              </div>
              <div>
                <Sub>{countryValue === ANYWHERE ? 'Cities' : `Cities in ${countryName(countryValue)}`}</Sub>
                <Chips label="Cities" options={cityList.map((c) => ({ value: c.key, label: c.key }))} value={list('cities')} onPick={(v) => toggleList('cities', v)} counts={Object.fromEntries(cityList.filter((c) => c.count).map((c) => [c.key, c.count]))} />
                {countryValue !== ANYWHERE && !cityFacet?.facets?.city?.length && (
                  <p role="status" className="mt-1 text-xs text-muted-foreground">{cityError ? 'Cities are not available right now. Type a city in the search box instead.' : 'Loading cities'}</p>
                )}
              </div>
            </Section>

            <Section id="work" title="Work type">
              <div><Sub>Workplace</Sub><Chips label="Workplace" options={WORKPLACE.slice(1)} value={[g('workplace_type')]} onPick={(v) => pickOne('workplace_type', v)} counts={counts('work_mode')} /></div>
              <div><Sub>Employment type</Sub><Chips label="Employment type" options={entries(EMPLOYMENT)} value={[g('employment_type')]} onPick={(v) => pickOne('employment_type', v)} /></div>
            </Section>

            <Section id="pay" title="Pay & notice" hint="Postings that do not state pay or notice are kept.">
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
            </Section>

            <Section id="skills" title="Must have skills" hint="Only jobs that list every skill you add here. Skills you type in the search box are never required; they just rank jobs higher.">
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
              <div><Sub>Company type</Sub><Chips label="Company type" options={entries(COMPANY_TYPES)} value={[g('company_type')]} onPick={(v) => pickOne('company_type', v)} /></div>
              <div>
                <Sub>Hide companies</Sub>
                <p className="mb-2 text-xs font-normal text-muted-foreground">Postings from blocked companies are hidden from your results. Saved in this browser only.</p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!blockedInput.trim()) return;
                    addBlockedCompany(blockedInput.trim());
                    setBlockedInput('');
                  }}
                  className="flex max-w-sm gap-2"
                >
                  <input
                    aria-label="Add company to hide"
                    value={blockedInput}
                    onChange={(e) => setBlockedInput(e.target.value)}
                    placeholder="e.g. Infosys, Wipro"
                    className="h-9 min-w-0 flex-1 rounded-xs border border-border-strong bg-card px-3 text-sm font-normal outline-none focus:border-foreground"
                  />
                  <Button type="submit" disabled={!blockedInput.trim()} size="sm">Hide</Button>
                </form>
                {blockedCompanies.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Blocked companies">
                    {blockedCompanies.map((c) => (
                      <span
                        key={c}
                        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-muted/60 pl-2.5 pr-1 text-xs font-normal text-foreground"
                      >
                        <span>{c}</span>
                        <button
                          type="button"
                          onClick={() => removeBlockedCompany(c)}
                          aria-label={`Unblock ${c}`}
                          className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer transition-colors"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </Section>


            <Section id="posted" title="Posted date">
              <Chips label="Posted date" options={DATES.slice(1)} value={[g('date')]} onPick={(v) => pickOne('date', v)} />
            </Section>

            <Section id="other" title="More options">
              <div className="sm:hidden">
                <Sub>Saved searches</Sub>
                {!signedIn && <p className="text-sm text-muted-foreground">Sign in to save searches.</p>}
                <SavedList saved={saved} fromSaved={fromSaved} onPick={setDraft} onDelete={onDeleteSaved} />
              </div>
            </Section>
          </div>
        </div>

        <footer className="flex items-center gap-2 border-t border-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <Button variant="ghost" onClick={clear} disabled={!draft.toString()}>Clear{activeCount ? ` (${activeCount})` : ''}</Button>
          {canSave && signedIn && draft.toString() && (
            <Button variant="secondary" onClick={() => void onSave(draft)}><Bookmark aria-hidden="true" /><span className="hidden sm:inline">Save this search</span><span className="sm:hidden">Save</span></Button>
          )}
          {canSave && signedIn && draft.toString() && (
            <Button variant="secondary" onClick={() => void onAlert(draft)}><Bell aria-hidden="true" /><span>Alert me</span></Button>
          )}
          <Button variant="primary" size="lg" className="ml-auto" onClick={apply} aria-live="polite">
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
