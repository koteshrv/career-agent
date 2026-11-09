import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams, useParams, useNavigate, useLocation } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { Search, AlertCircle, RefreshCw, ArrowLeft, SearchX, X } from 'lucide-react';
import { appliedFilters, SOURCE_LABEL } from '../lib/appliedFilters';
import { countryName } from '../lib/countries';
import { fromServerMatch, useEvaluations } from '../lib/evaluations';
import { jobsParams, profilePlace } from '../lib/jobQuery';
import { useProfileReadyForAi, useSearchDefaults, useStoredProfile } from '../lib/profileStorage';
import type { Job, JobDetailResponse, JobsResponse } from '../lib/api';
import { defaultCountry } from '../lib/defaultCountry';
import { shownScore, sortByShownScore } from '../lib/shownScore';
import { fetcher, ApiError, DEFAULT_FEED_URL, defaultFeedFetcher } from '../lib/api';
import { cachedFetcher, swrFetch } from '../lib/pageCache';
import { JobRow, JobRowSkeleton } from '../components/JobRow';
import { passes, FILTER_KEYS } from '../lib/searchFilters';
import { useBlockedCompanies, isCompanyBlocked } from '../lib/blockedCompanies';
import { Onboarding } from '../components/Onboarding';
import { AiWorking } from '../components/AiWorking';
import { Skeleton } from '../components/ui/skeleton';
import { JobsToolbar } from '../components/JobsToolbar';
import { ReadingPane } from '../components/ReadingPane';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { ResumeHint } from '../components/ResumeHint';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { saas, type Candidate, type CandidatesResponse } from '../lib/saas/client';
import { useEstimates } from '../lib/saas/estimates';
import type { Estimate } from '../lib/matchEstimate';
import { QuotaNotice, ResultCapNotice } from '../components/QuotaNotice';
import { RankAllControl } from '../components/RankAllControl';

const PAGE_SIZE = 50;
/** The list's scroll offset per feed (mode + filters) for this tab: back, or the tab bar, returns to the same row. */
const feedScroll = new Map<string, number>();


/** Jobs (`all`) is the whole feed with the user's own filters. For you (`matches`) searches with the profile's defaults and can triage with AI. */
export function Home({ mode }: { mode: 'all' | 'matches' }) {
  const { id: pathId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  // The account's search defaults and profile (signed out: empty).
  const defaults = useSearchDefaults();
  const profile = useStoredProfile();
  const hasDefaults = Boolean(defaults.roles || defaults.keywords);
  const place = useMemo(() => profilePlace(profile, defaults), [profile, defaults]);
  const evaluations = useEvaluations();
  const [isRetrying, setIsRetrying] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { session } = useAuth();
  const profileReady = useProfileReadyForAi();
  const hasProfile = Boolean(profileReady || profile.skills?.length);
  const [blockedCompanies, { removeBlockedCompany }] = useBlockedCompanies();

  // No country in the URL and the API named none (no Cloudflare header): ask /api/geo, else search everywhere (no country).
  const [implicitCountry, setImplicitCountry] = useState('');
  const [geoDone, setGeoDone] = useState(false);
  const extraKey = new URLSearchParams(FILTER_KEYS.flatMap((k) => (searchParams.get(k) ? [[k, searchParams.get(k)!] as [string, string]] : []))).toString();
  const extraParams = useMemo(() => new URLSearchParams(extraKey), [extraKey]);
  const filters = {
    q: searchParams.get('q') || '',
    company: searchParams.get('company') || '',
    date: searchParams.get('date') || '',
    country: searchParams.get('country') || (searchParams.get('anywhere') === '1' ? '' : implicitCountry),
    workplace: searchParams.get('workplace_type') || '',
    // The search box's parsed filters and the filter bar's choices (see lib/searchFilters.ts).
    extra: extraParams,
    anywhere: searchParams.get('anywhere') === '1',
  };
  const hasActiveFilters = Boolean(filters.q || filters.company || filters.date || filters.country || filters.workplace || extraKey || filters.anywhere);

  // The Jobs list uses the server ranking when signed in with a profile, so a reload shows the same order; filters the
  // ranking cannot apply (city, seniority, hidden, anywhere) fall back to the latest-first search.
  const candFilters = { q: filters.q, company: filters.company, country: filters.country, workplace: filters.workplace, date: filters.date };
  const candQuery = JSON.stringify(candFilters);
  const candActive = Boolean(session) && hasDefaults && (geoDone || Boolean(searchParams.get('country')) || filters.anywhere) && (!extraKey && !filters.anywhere);
  const { data: candPages, error: candError, size: candSize, setSize: setCandSize, isValidating: candValidating, mutate: candMutate } = useSWRInfinite<CandidatesResponse>(
    (i, prev: CandidatesResponse | null) => (!candActive || (prev && !prev.has_more) ? null : ['v1/matches/candidates', candQuery, i]),
    ([, q, i]: [string, string, number]) => {
      const load = () => saas().listCandidates({ ...JSON.parse(q), limit: PAGE_SIZE, offset: i * PAGE_SIZE });
      // The first page comes from the last visit at once (the server's ranking takes seconds when its own cache is cold) and is swapped for the fresh one when that arrives.
      return i === 0 && session
        ? swrFetch(`cand:${session.user.id}:${JSON.stringify([defaults.roles, defaults.keywords])}:${q}`, load, (d) => { void candMutate((pages) => (pages ? [d, ...pages.slice(1)] : [d]), { revalidate: false }); })
        : load();
    },
    { revalidateFirstPage: false, revalidateOnFocus: false, shouldRetryOnError: false }
  );
  const candidates = useMemo<Candidate[]>(() => (candPages ? candPages.flatMap((p) => p?.candidates ?? []) : []), [candPages]);
  const candLast = candPages?.[candPages.length - 1];
  const candPending = candActive && !candPages && !candError;
  const candFailed = Boolean(candError) && candidates.length === 0;
  const fromCand = candActive && !candFailed && !candPending && (candidates.length > 0 || hasActiveFilters);
  const rankingPreparing = fromCand && candPages?.[0]?.mode === 'keyword' && !hasActiveFilters;
  const candLoadingMore = candActive && candSize > 0 && candPages !== undefined && typeof candPages[candSize - 1] === 'undefined';

  const selectedJobId = pathId || searchParams.get('job') || '';
  const baseParams = jobsParams('all', filters, defaults, place);
  const baseKey = baseParams.toString();

  const setJob = useCallback((id: string | null) => {
    // If we're using path routing, we navigate preserving search params (but deleting the legacy ?job=)
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('job'); // ensure clean URL
    const qs = nextParams.toString() ? '?' + nextParams.toString() : '';
    const basePath = '/jobs';
    
    // Opening a posting from the list is a history entry, so a phone's back gesture returns to the list; switching
    // postings replaces it. Closing one that was opened that way goes back instead of stacking another list entry.
    if (id) {
      navigate(basePath + '/' + id + qs, { replace: Boolean(selectedJobId), state: selectedJobId ? location.state : { fromList: true } });
    } else if ((location.state as { fromList?: boolean } | null)?.fromList) {
      navigate(-1);
    } else {
      navigate(basePath + qs, { replace: true });
    }
  }, [searchParams, selectedJobId, location.state, navigate]);

  const handleSelectJob = useCallback((job: Job) => {
    setJob(job.id);
  }, [setJob]);

  // Jobs with no filters is the default feed: one public, uncounted list, the same for everyone.
  const defaultFeed = !baseKey;
  // Each page starts where the last one ended, so this works whether the API serves 20 or 50 per page.
  const getKey = (_pageIndex: number, prev: JobsResponse | null) => {
    if (candPending || fromCand) return null;
    if (prev && !prev.has_more) return null;
    if (defaultFeed) return prev ? null : DEFAULT_FEED_URL;
    const p = new URLSearchParams(baseKey);
    // Signed in with a profile: the API orders every page by the score the rows show (a keyword search is otherwise relevance-ordered).
    if (session && profileReady && !p.has('sort')) p.set('sort', 'match');
    p.set('limit', String(PAGE_SIZE));
    p.set('offset', String(prev ? prev.offset + prev.limit : 0));
    return `/v1/jobs?${p.toString()}`;
  };

  // Each page remembers the search that produced it (`_k`), so a page kept from the previous search is told apart.
  const listFetcher = (url: string) => (url === DEFAULT_FEED_URL ? defaultFeedFetcher() : (cachedFetcher(url) as Promise<JobsResponse>)).then((d) => ({ ...d, _k: baseKey }));
  // keepPreviousData: a new search leaves the old results on screen (dimmed) until the new ones arrive, instead of a skeleton flash.
  const { data, size, setSize, error, mutate, isValidating } = useSWRInfinite<JobsResponse>(getKey, listFetcher, {
    revalidateFirstPage: false,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: true,
  });
  const stale = Boolean(data?.[0]) && data![0]._k !== baseKey && isValidating;

  const handleRetry = async () => {
    setIsRetrying(true);
    try {
      setSize(1);
      await mutate(undefined, { revalidate: true });
    } finally {
      setIsRetrying(false);
    }
  };

  // The ranked list (signed in) never learns a country from a job search, so ask /api/geo up front whenever none is chosen.
  const needsCountry = !implicitCountry && !geoDone && !searchParams.get('country') && !filters.anywhere;
  useEffect(() => {
    if (!needsCountry) return;
    let live = true;
    fetch('/api/geo').then((r) => r.json()).catch(() => null).then((g) => { if (live) { setImplicitCountry(defaultCountry({ geo: g?.country })); setGeoDone(true); } });
    return () => { live = false; };
  }, [needsCountry]);

  const impliedCountry = useMemo(() => {
    if (searchParams.get('country')) return undefined;
    const country = data?.[0]?.country || implicitCountry || 'IN';
    const source = data?.[0]?.country ? data[0].country_source : (place.country ? 'profile' : 'ip');
    return {
      country,
      name: countryName(country),
      source: (source ?? 'ip') as 'profile' | 'ip' | 'request',
    };
  }, [searchParams, data, implicitCountry, place.country]);
  const applied = useMemo(
    () => appliedFilters(searchParams, impliedCountry, { blockedCompanies, onRemoveBlockedCompany: removeBlockedCompany }),
    [searchParams, impliedCountry, blockedCompanies, removeBlockedCompany]
  );

  const rawJobs = useMemo(() => (data ? data.flatMap((page) => (page && Array.isArray(page.jobs) ? page.jobs : [])) : []), [data]);
  // One estimate per job: from the candidates themselves, else POST /v1/matches/estimate for the loaded postings (signed in only).
  const rawIds = useMemo(() => rawJobs.map((j) => j.id), [rawJobs]);
  const fetchedEstimates = useEstimates(rawIds, Boolean(session) && !fromCand);
  const estimateOf = useMemo<Record<string, Estimate>>(
    () => (fromCand ? Object.fromEntries(candidates.map((c) => [c.job.id, c])) : fetchedEstimates),
    [fromCand, candidates, fetchedEstimates]
  );
  // An AI score the estimate sources carry counts as the job's evaluation; estimateOf also keeps the estimate for side-by-side display.
  const estEvaluations = useMemo(
    () => Object.fromEntries(Object.entries(estimateOf).filter(([, e]) => typeof e.score === 'number').map(([id, e]) => [id, fromServerMatch({ job: { id }, score: e.score as number, reason: '', scored_at: '', verdict: e.verdict ?? undefined })])),
    [estimateOf]
  );
  const evaluationOf = useCallback((job: Job) => evaluations[job.id] ?? estEvaluations[job.id], [evaluations, estEvaluations]);
  const scoreOf = useCallback((job: Job) => shownScore(evaluationOf(job), estimateOf[job.id]), [evaluationOf, estimateOf]);

  const jobs = useMemo(() => {
    const base = fromCand ? candidates.map((c) => c.job) : rawJobs;
    const shown = base.filter((j) => {
      if (isCompanyBlocked(j.company, blockedCompanies)) return false;
      if (extraParams.size && !passes(j, extraParams, blockedCompanies)) return false;
      return true;
    });
    // Best shown score first (the AI score, else the estimate the row displays); unscored postings follow in the API's order.
    return fromCand ? shown : sortByShownScore(shown, scoreOf);
  }, [fromCand, candidates, rawJobs, extraParams, scoreOf, blockedCompanies]);

  // Fetch the description renderer once a list is on screen, so the first posting opens without a chunk wait.
  const haveRows = rawJobs.length > 0;
  useEffect(() => {
    if (!haveRows) return;
    const t = setTimeout(() => void import('../components/Markdown'), 800);
    return () => clearTimeout(t);
  }, [haveRows]);

  const total = fromCand ? undefined : data?.[0]?.total;
  const last = data?.[data.length - 1];
  const isLoadingInitialData = candPending || (!fromCand && !data && !error);
  const isLoadingMore = isLoadingInitialData || (fromCand ? candLoadingMore : size > 0 && data !== undefined && typeof data[size - 1] === 'undefined');
  // Only promise a resume step to someone who has one; no fake completion, the block just goes when data arrives.
  const loadSteps = ['Fetching fresh postings', profileReady ? 'Reading your resume and skills' : 'Reading your preferences', profileReady ? 'Matching and ranking for you' : 'Matching with your preferences'];
  const isEmpty = !isLoadingInitialData && !error && jobs.length === 0;
  const isReachingEnd = isEmpty || (fromCand ? candLast?.has_more !== true : last?.has_more === false);
  // The API stopped this search at the caller's result cap (20 signed out, 200 Free, 400 Pro).
  const capped = !fromCand && last?.capped ? last : null;
  const dailyLimit = error instanceof ApiError && error.daily;
  // An error on a later page keeps the postings already loaded; only an error with nothing to show replaces the list.
  const failedEmpty = Boolean(error) && jobs.length === 0;
  // The unfiltered feed stops at the API's shallow depth; say so instead of implying that is everything.
  const shallowEnd = isReachingEnd && !hasActiveFilters && rawJobs.length >= 20;

  // Infinite scroll: a sentinel well below the fold asks for the next page before the user reaches it.
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!root || !target || isReachingEnd || error || fromCand) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !isLoadingMore && !isValidating && !stale) setSize((s) => s + 1);
      },
      { root, rootMargin: '0px 0px 1600px 0px' }
    );
    io.observe(target);
    return () => io.disconnect();
  }, [isReachingEnd, isLoadingMore, isValidating, stale, error, setSize, rawJobs.length, fromCand, jobs.length]);

  // Put the list back where this feed was left once enough pages have loaded to reach it, on mount, on a filter change
  // (a different feed, so usually the top) and when a phone closes a posting and the list shows again.
  const scrollKey = `${mode}?${baseKey}`;
  const restoreTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    restoreTo.current = feedScroll.get(scrollKey) ?? 0;
  }, [scrollKey, selectedJobId]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const want = restoreTo.current;
    if (!el || want === null || el.offsetParent === null) return;
    el.scrollTop = want;
    if (el.scrollTop >= want - 1 || isReachingEnd) restoreTo.current = null;
  }, [scrollKey, selectedJobId, jobs.length, isReachingEnd]);
  const rememberScroll = (e: { currentTarget: HTMLDivElement }) => {
    if (restoreTo.current === null) feedScroll.set(scrollKey, e.currentTarget.scrollTop);
  };

  // Desktop keeps a posting open at all times; phones open one only on tap. A deep link (/jobs/:id, ?job=) to a
  // posting outside the loaded list is fetched by id; the key matches ReadingPane's, so SWR asks only once.
  const listed = useMemo(() => (selectedJobId ? jobs.find((j) => j.id === selectedJobId) : undefined), [jobs, selectedJobId]);
  const { data: linkedData, error: linkedError } = useSWR<JobDetailResponse>(selectedJobId ? `/v1/jobs/${selectedJobId}` : null, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const candidateJob = selectedJobId ? listed || linkedData?.job || null : jobs[0] ?? null;
  const selectedJob = candidateJob && isCompanyBlocked(candidateJob.company, blockedCompanies) ? jobs[0] ?? null : candidateJob;
  const linkGone = !selectedJob && linkedError instanceof ApiError && (linkedError.status === 404 || linkedError.status === 400);
  const detailOpen = Boolean(selectedJobId);

  const summary = isLoadingInitialData
    ? 'Loading'
    : stale
    ? 'Searching'
    : failedEmpty
    ? dailyLimit ? 'Daily limit reached' : 'Feed unavailable'
    : total !== undefined && capped?.cap && total > capped.cap
    ? `${total.toLocaleString()}${data?.[0]?.total_capped ? '+' : ''} matches, first ${capped.cap.toLocaleString()} shown`
    : total !== undefined
    ? `${total.toLocaleString()}${data?.[0]?.total_capped ? '+' : ''} ${total === 1 ? 'match' : 'matches'}`
    : !hasActiveFilters
    ? 'Latest postings'
    : `${jobs.length.toLocaleString()}${isReachingEnd ? '' : '+'} ${jobs.length === 1 ? 'posting' : 'postings'}`;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <Onboarding />
      <div className="mx-auto flex w-full max-w-[1760px] flex-1 min-h-0 flex-col gap-6 px-4 pt-6 pb-4 sm:px-6 xl:px-10 md:pb-8">
        <ResumeHint className="-mt-2" to="/profile#resume" message="Browser extension not connected. Add your resume to get AI match scores." actionLabel="Add resume" onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))} />
        <div className={cn(detailOpen && 'hidden lg:block')}>
          <JobsToolbar
            servedCountry={searchParams.get('country') ? undefined : (data?.[0]?.country || implicitCountry || 'IN')}
            servedSource={data?.[0]?.country ? data[0].country_source : (place.country ? 'profile' : implicitCountry ? 'ip' : 'ip')}
            ignored={data?.[0]?.parsed?.ignored}
            resultSummary={summary}
            filtersOpen={filtersOpen}
            onFiltersOpenChange={setFiltersOpen}
          />
          {(applied.length > 0 || (session && hasProfile)) && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5" aria-label="Applied filters and ranking">
              {applied.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex min-h-[44px] sm:min-h-9 items-center gap-2 rounded-full border border-border bg-card pl-3.5 pr-1.5 py-1 text-sm shadow-xs transition-colors hover:border-border-strong"
                >
                  <span className="font-medium text-foreground">{f.label}</span>
                  <span className="text-xs text-muted-foreground">{SOURCE_LABEL[f.source]}</span>
                  <span className="h-3.5 w-px bg-border/80 shrink-0" aria-hidden="true" />
                  <div className="flex items-center gap-0.5">
                    {f.source === 'profile' ? (
                      <Link
                        to="/profile#search-defaults"
                        aria-label={`Edit ${f.label} in profile search defaults`}
                        className="inline-flex min-h-[44px] sm:min-h-7 items-center justify-center px-2 text-xs font-medium text-primary-text underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground rounded-xs"
                      >
                        Edit
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setFiltersOpen(true)}
                        aria-label={`Edit ${f.label} filter`}
                        className="inline-flex min-h-[44px] sm:min-h-7 items-center justify-center px-2 text-xs font-medium text-primary-text underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground rounded-xs cursor-pointer"
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (f.onRemove) {
                          f.onRemove();
                        } else {
                          const next = f.without(searchParams);
                          next.delete('job');
                          setSearchParams(next);
                        }
                      }}
                      aria-label={`Remove ${f.label} filter`}
                      className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-7 sm:min-w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </span>
              ))}
              {session && hasProfile && (
                <RankAllControl
                  filters={candFilters}
                  mode={candPages?.[0]?.mode}
                  onReady={() => { void candMutate(undefined, { revalidate: true }); }}
                />
              )}
            </div>
          )}
        </div>

        <div className="flex flex-1 min-h-0 gap-8">
            {/* List */}
            <section aria-label="Job postings" className={cn('min-h-0 w-full flex-col lg:flex lg:w-[400px] xl:w-[440px] lg:shrink-0', detailOpen ? 'hidden' : 'flex')}>
              <div ref={scrollRef} onScroll={rememberScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-card">
                {isLoadingInitialData && (
                  <div aria-label="Loading postings">
                    <AiWorking className="border-b border-border px-5 py-4" steps={loadSteps} stepMs={3500} />
                    <ul aria-hidden="true">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <JobRowSkeleton key={i} />
                      ))}
                    </ul>
                  </div>
                )}

                {rankingPreparing && (
                  <p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Your ranking is still being prepared. It improves as jobs are indexed.</p>
                )}

                {candPages?.[0]?.mode === 'exact' && (
                  <p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Exact ranking: every job matching your filters is scored and ranked for your profile.</p>
                )}

                {failedEmpty && dailyLimit && <QuotaNotice className="px-5 py-6" />}

                {failedEmpty && !dailyLimit && (
                  <EmptyState
                    icon={<AlertCircle />}
                    title="The job feed is not reachable"
                    body={error.message || 'The service may be restarting. Try again in a moment.'}
                    action={
                      <>
                        <Button variant="primary" onClick={handleRetry} disabled={isRetrying}>
                          <RefreshCw className={isRetrying ? 'animate-spin' : ''} />
                          {isRetrying ? 'Connecting' : 'Try again'}
                        </Button>
                        {hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>}
                      </>
                    }
                  />
                )}

                {isEmpty && (
                  <EmptyState
                    icon={<Search />}
                    title="No postings match"
                    body={hasActiveFilters ? 'Remove a keyword or widen the filters.' : 'The feed is empty right now. Check back soon.'}
                    action={hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>}
                  />
                )}

                {jobs.length > 0 && !isLoadingInitialData && (
                  <ul className={cn(stale && 'opacity-60 transition-opacity')} aria-busy={stale || undefined}>
                    {jobs.map((job) => (
                      <JobRow key={job.id} estimate={estimateOf[job.id]} evaluation={evaluationOf(job)} job={job} selected={selectedJob?.id === job.id} hasProfile={hasProfile} href={'/jobs/' + job.id + (searchParams.toString() ? '?' + searchParams.toString() : '')} onSelect={handleSelectJob} />
                    ))}
                    {!isReachingEnd && !error && !fromCand && Array.from({ length: 3 }).map((_, i) => <JobRowSkeleton key={`tail${i}`} />)}
                  </ul>
                )}
                <div ref={sentinelRef} aria-hidden="true" className="h-px" />

                {fromCand && candLast?.has_more && (
                  <div className="flex justify-center p-3">
                    <Button size="sm" onClick={() => (candError ? candMutate() : setCandSize((n) => n + 1))} disabled={candLoadingMore || candValidating}>
                      {candLoadingMore ? 'Loading' : candError ? 'Try again' : 'Load more'}
                    </Button>
                  </div>
                )}

                {error && jobs.length > 0 && (dailyLimit ? (
                  <QuotaNotice className="sticky bottom-0 border-t border-border-strong" />
                ) : (
                  <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 text-sm text-muted-foreground">
                    The next postings did not load.
                    <Button size="sm" onClick={() => mutate()} disabled={isValidating}>
                      <RefreshCw className={isValidating ? 'animate-spin' : ''} />
                      Try again
                    </Button>
                  </div>
                ))}

                {jobs.length > 0 && isReachingEnd && !isEmpty && capped && (
                  <ResultCapNotice reason={capped.reason} cap={capped.cap} className="border-t border-border-strong" />
                )}

                {jobs.length > 0 && isReachingEnd && !isEmpty && !capped && (
                  <p className="p-3 text-center text-sm text-muted-foreground">
                    {shallowEnd ? 'That is the latest from every employer. Search or filter to see all of their postings.' : 'End of results'}
                  </p>
                )}
              </div>
            </section>

            {/* Reading pane */}
            {selectedJob ? (
              <section aria-label="Job details" className={cn('min-h-0 min-w-0 flex-1', detailOpen ? 'block' : 'hidden lg:block')}>
                <ReadingPane key={selectedJob.id} forYou={false} estimate={estimateOf[selectedJob.id]} evaluation={evaluationOf(selectedJob)} job={selectedJob} onBack={() => setJob(null)} />
              </section>
            ) : selectedJobId ? (
              <section aria-label="Job details" className="min-h-0 min-w-0 flex-1 rounded-md border border-border bg-card">
                {linkedError instanceof ApiError && linkedError.daily ? (
                  <div className="max-w-md p-2">
                    {/* The list beside it already says so on wide screens. */}
                    <QuotaNotice className={cn(failedEmpty && 'lg:hidden')} />
                    <Button className="ml-4 sm:ml-5" onClick={() => setJob(null)}>
                      <ArrowLeft />
                      Back to jobs
                    </Button>
                  </div>
                ) : linkGone || linkedError ? (
                  <EmptyState
                    icon={<SearchX />}
                    title={linkGone ? 'This posting has closed or moved' : 'This posting did not load'}
                    body={linkGone ? 'The employer took it down or changed its link. Search for the role to find it again.' : linkedError.message}
                    action={
                      <Button onClick={() => setJob(null)}>
                        <ArrowLeft />
                        Back to jobs
                      </Button>
                    }
                  />
                ) : (
                  <p className="p-6 text-sm text-muted-foreground" aria-busy="true">Loading the posting</p>
                )}
              </section>
            ) : isLoadingInitialData ? (
              <section aria-hidden="true" className="hidden min-h-0 min-w-0 flex-1 rounded-md border border-border bg-card p-6 lg:block">
                <Skeleton className="h-6 w-1/2" />
                <Skeleton className="mt-3 h-4 w-1/3" />
                <div className="mt-6 space-y-2.5">{['w-full', 'w-11/12', 'w-3/4', 'w-full', 'w-2/3'].map((w, i) => <div key={i} className={cn('ca-shimmer h-3.5 rounded-sm bg-muted', w)} />)}</div>
              </section>
            ) : null}
          </div>
      </div>
    </div>
  );
}
