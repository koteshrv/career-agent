import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useParams, useNavigate, useLocation, Link, Navigate } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { usePoll } from '../lib/usePoll';
import { useNoIndex } from '../lib/docMeta';
import { Search, AlertCircle, Loader2, RefreshCw, ArrowLeft, SearchX } from 'lucide-react';
import { searchNotice } from '../lib/searchNotice';
import { fromServerMatch, useEvaluations, type JobEvaluation } from '../lib/evaluations';
import { countLine, countUrl, jobsParams, listUrl, pageFilters, profilePlace } from '../lib/jobQuery';
import { useProfileReadyForAi, useSearchDefaults, useStoredProfile } from '../lib/profileStorage';
import type { Job, JobDetailResponse, JobsResponse } from '../lib/api';
import { countryName } from '../lib/countries';
import { shownScore, sortByShownScore } from '../lib/shownScore';
import { emptyRelaxations, profileConflict } from '../lib/appliedFilters';
import { fetcher, ApiError, DEFAULT_FEED_URL, defaultFeedFetcher } from '../lib/api';
import { isRetryableFeedError, isSearchUnavailableError, computeRetryDelay, canRetryFeed, saveLastFeed, loadLastFeed } from '../lib/feedRetry';
import { cachedFetcher, swrFetch } from '../lib/pageCache';
import { JobRow, JobRowSkeleton } from '../components/JobRow';
import { Onboarding } from '../components/Onboarding';
import { AiWorking } from '../components/AiWorking';
import { Skeleton } from '../components/ui/skeleton';
import { ResumeHint } from '../components/ResumeHint';
import { JobsToolbar } from '../components/JobsToolbar';
import { ReadingPane } from '../components/ReadingPane';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { cn } from '../lib/utils';
import { track } from '../lib/track';
import { useAuth } from '../context/AuthContext';
import { saas, type Candidate, type CandidatesResponse } from '../lib/saas/client';
import { SortMenu, type SortKey } from '../components/SortMenu';
import { useEstimates } from '../lib/saas/estimates';
import type { Estimate } from '../lib/matchEstimate';
import { QuotaNotice, ResultCapNotice } from '../components/QuotaNotice';
import { RankAllControl } from '../components/RankAllControl';
import { forYouEmptyText } from '../lib/rankAll';
import { SELFHOST } from '../lib/mode';
import { useHiddenJobs } from '../lib/useHiddenJobs';
import { BulkEvaluateBar } from '../components/BulkEvaluateBar';
import { NextSteps } from '../components/NextSteps';

const PAGE_SIZE = 50;
/** The list's scroll offset per feed (mode + filters) for this tab: back, or the tab bar, returns to the same row. */
const feedScroll = new Map<string, number>();

/** Next page loading: a spinner with a label and two skeleton rows (static under reduced motion). */
function LoadingMore() {
  return (
    <>
      <li role="status" className="flex items-center justify-center gap-2 px-4 py-3 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />Loading more jobs
      </li>
      <JobRowSkeleton />
      <JobRowSkeleton />
    </>
  );
}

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
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [isAutoRetrying, setIsAutoRetrying] = useState(false);
  const [retriesExhausted, setRetriesExhausted] = useState(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const totalElapsedMsRef = useRef<number>(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { session } = useAuth();
  const profileReady = useProfileReadyForAi();
  const hasProfile = Boolean(profileReady || profile.skills?.length);

  // No country in the URL: a signed-in profile placed in India searches India (a removable pill; "anywhere" opts out),
  // otherwise everywhere. Without it a worldwide-open profile ranked US roles first for an Indian user.
  const implicitCountry = session ? place.country : '';
  // The one place the page's URL becomes search filters; the results list and the filters dialog's count both use it (lib/jobQuery.ts).
  const filters = pageFilters(searchParams, implicitCountry);
  const extraKey = filters.extra!.toString();
  // The ranking applies a city, company type and industry (see candFilters); any other extra filter still falls back to the latest-first search.
  const extraKeyBeyondCities = [...filters.extra!.keys()].some((k) => !['cities', 'company_type', 'industry'].includes(k));
  const hasActiveFilters = Boolean(filters.q || filters.company || filters.date || filters.country || filters.workplace || extraKey || filters.anywhere);

  // The Jobs list uses the server ranking when signed in with a profile, so a reload shows the same order; filters the
  // ranking cannot apply (city, seniority, hidden, anywhere) fall back to the latest-first search.
  // Newest is the server's too: the newest of every ranked match, not of the rows loaded so far.
  const isUnsignedDefault = !session && !hasActiveFilters;
  const [userSort, setUserSort] = useState<SortKey | null>(null);
  const sort: SortKey = isUnsignedDefault ? 'newest' : (userSort ?? 'best');
  const [aiOnly, setAiOnly] = useState(false);
  const candFilters = { ...(sort !== 'best' ? { sort } : {}), ...(aiOnly ? { ai_only: true } : {}), q: filters.q, company: filters.company, country: filters.country, workplace: filters.workplace, date: filters.date, cities: filters.extra!.get('cities') || '', company_type: filters.extra!.get('company_type') || '', industry: filters.extra!.get('industry') || '', profile_off: searchParams.get('profile_off') || '' };
  const candQuery = JSON.stringify(candFilters);
  // Jobs is every matching job, newest first; only For you is ranked.
  const allJobs = mode === 'all';
  const candActive = Boolean(session) && hasDefaults && !allJobs && (!extraKeyBeyondCities && !filters.anywhere);
  // The fetcher below runs after render, but is declared inside the call that creates `mutate`: reach it through a ref.
  const candMutateRef = useRef<(fn: (pages?: CandidatesResponse[]) => CandidatesResponse[]) => unknown>(() => undefined);
  const { data: candPages, error: candError, size: candSize, setSize: setCandSize, isValidating: candValidating, mutate: candMutate } = useSWRInfinite<CandidatesResponse>(
    (i, prev: CandidatesResponse | null) => (!candActive || (prev && !prev.has_more) ? null : ['v1/matches/candidates', candQuery, i]),
    ([, q, i]: [string, string, number]) => {
      const load = () => saas().listCandidates({ ...JSON.parse(q), limit: PAGE_SIZE, offset: i * PAGE_SIZE });
      // The first page comes from the last visit at once (the server's ranking takes seconds when its own cache is cold) and is swapped for the fresh one when that arrives.
      return i === 0 && session
        ? swrFetch(`cand:${session.user.id}:${JSON.stringify([defaults.roles, defaults.keywords])}:${q}`, load, (d) => { void candMutateRef.current((pages) => (pages ? [d, ...pages.slice(1)] : [d])); })
        : load();
    },
    { revalidateFirstPage: false, revalidateOnFocus: false, shouldRetryOnError: false }
  );
  useEffect(() => { candMutateRef.current = (fn) => candMutate(fn, { revalidate: false }); }, [candMutate]);
  const candidates = useMemo<Candidate[]>(() => (candPages ? candPages.flatMap((p) => p?.candidates ?? []) : []), [candPages]);
  const candLast = candPages?.[candPages.length - 1];
  const candPending = candActive && !candPages && !candError;
  const candFailed = Boolean(candError) && candidates.length === 0;
  // For you never falls back to the public feed: a failed or empty ranking shows its own error or empty state.
  const fromCand = candActive && !candPending;
  const rankingPreparing = fromCand && candPages?.[0]?.mode === 'keyword' && !hasActiveFilters;
  const candLoadingMore = candActive && candSize > 0 && candPages !== undefined && typeof candPages[candSize - 1] === 'undefined';

  const selectedJobId = pathId || searchParams.get('job') || '';
  const baseKey = jobsParams(filters).toString();
  // Pages remember the feed that produced them: the same filters as Ranked and as All jobs are different lists.
  const feedKey = baseKey + (allJobs ? '#all' : '') + (sort !== 'best' ? `#sort=${sort}` : '');

  const searchedRef = useRef<string | null>(null);
  useEffect(() => {
    if (baseKey && searchedRef.current !== baseKey) {
      searchedRef.current = baseKey;
      track('search', { has_query: Boolean(filters.q) });
    }
  }, [baseKey, filters.q]);

  const setJob = useCallback((id: string | null) => {
    // If we're using path routing, we navigate preserving search params (but deleting the legacy ?job=)
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('job'); // ensure clean URL
    const qs = nextParams.toString() ? '?' + nextParams.toString() : '';
    const basePath = mode === 'matches' ? '/matches' : '/jobs';
    
    // Opening a posting from the list is a history entry, so a phone's back gesture returns to the list; switching
    // postings replaces it. Closing one that was opened that way goes back instead of stacking another list entry.
    if (id) {
      navigate(basePath + '/' + id + qs, { replace: Boolean(selectedJobId), state: selectedJobId ? location.state : { fromList: true } });
    } else if ((location.state as { fromList?: boolean } | null)?.fromList) {
      navigate(-1);
    } else {
      navigate(basePath + qs, { replace: true });
    }
  }, [searchParams, selectedJobId, location.state, navigate, mode]);

  const handleSelectJob = useCallback((job: Job) => {
    setJob(job.id);
  }, [setJob]);

  // Jobs with no filters is the default feed: one public, uncounted list, the same for everyone.
  const defaultFeed = !baseKey && !allJobs && !isUnsignedDefault && sort !== 'newest'; // All jobs asks for newest first, which the default feed (round-robin per company) is not
  // Each page starts where the last one ended, so this works whether the API serves 20 or 50 per page.
  const getKey = (_pageIndex: number, prev: JobsResponse | null) => {
    if (candPending || fromCand) return null;
    if (prev && !prev.has_more) return null;
    if (defaultFeed) return prev ? null : DEFAULT_FEED_URL;
    // Jobs tab with no filters: the same newest-first list for everyone, public so the edge serves it.
    if (allJobs && !baseKey) return `${DEFAULT_FEED_URL}?sort=recent&limit=20&offset=${prev ? prev.offset + prev.limit : 0}`;
    // Signed in with a profile: the API orders every page by the score the rows show (a keyword search is otherwise relevance-ordered).
    // All jobs or newest sort: strictly newest first, also with a search typed (the API otherwise orders a search by relevance).
    return listUrl(filters, { ...(allJobs || sort === 'newest' ? { sort: 'recent' } : session && profileReady ? { sort: 'match' } : {}), limit: String(PAGE_SIZE), offset: String(prev ? prev.offset + prev.limit : 0) });
  };

  // Each page remembers the search that produced it (`_k`), so a page kept from the previous search is told apart.
  const listFetcher = (url: string) =>
    (url.startsWith(DEFAULT_FEED_URL) ? defaultFeedFetcher(url) : (cachedFetcher(url) as Promise<JobsResponse>)).then((d) => {
      saveLastFeed(feedKey, d);
      return { ...d, _k: feedKey };
    });
  // keepPreviousData: a new search leaves the old results on screen (dimmed) until the new ones arrive, instead of a skeleton flash.
  const { data, size, setSize, error: feedError, mutate, isValidating } = useSWRInfinite<JobsResponse>(getKey, listFetcher, {
    revalidateFirstPage: false,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: true,
  });
  const error = fromCand ? (candFailed ? candError : undefined) : feedError;
  // Not tied to isValidating: that flips a render late, and the old count would show for that moment.
  // The ranked list fetches no plain-feed page, so pages left over from the plain feed are not 'loading' then.
  const stale = !fromCand && Boolean(data?.[0]) && data![0]._k !== feedKey && !error;

  // Reset retry state when feedKey changes
  useEffect(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    totalElapsedMsRef.current = 0;
    const t = setTimeout(() => {
      setRetryAttempt(0);
      setIsAutoRetrying(false);
      setRetriesExhausted(false);
    }, 0);
    return () => clearTimeout(t);
  }, [feedKey]);

  // Reset retry state when new data arrives
  useEffect(() => {
    if (data && !error) {
      if (data[0]?.jobs?.length) {
        saveLastFeed(feedKey, data[0]);
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      totalElapsedMsRef.current = 0;
      const t = setTimeout(() => {
        setRetryAttempt(0);
        setIsAutoRetrying(false);
        setRetriesExhausted(false);
      }, 0);
      return () => clearTimeout(t);
    }
  }, [data, error, feedKey]);

  // Clear timer on unmount
  useEffect(() => {
    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  const isRetryable = isRetryableFeedError(error);
  const isSearchUnavailable = isSearchUnavailableError(error);

  // Auto-retry effect with backoff (honoring Retry-After, up to 4 attempts, jittered, capped)
  useEffect(() => {
    if (!error || !isRetryable) return;

    const nextAttempt = retryAttempt + 1;
    if (!canRetryFeed(nextAttempt, totalElapsedMsRef.current, error)) {
      const t = setTimeout(() => {
        setRetriesExhausted(true);
        setIsAutoRetrying(false);
      }, 0);
      return () => clearTimeout(t);
    }

    const retryAfter = error instanceof ApiError ? error.retryAfterSecs : null;
    const delay = computeRetryDelay(nextAttempt, retryAfter);
    totalElapsedMsRef.current += delay;

    const t = setTimeout(() => {
      setIsAutoRetrying(true);
    }, 0);

    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
    }

    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      setRetryAttempt(nextAttempt);
      void (fromCand ? candMutate() : mutate(undefined, { revalidate: true }));
    }, delay);

    return () => {
      clearTimeout(t);
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [error, retryAttempt, isRetryable, mutate, fromCand, candMutate]);

  const handleRetry = async () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setIsRetrying(true);
    setRetriesExhausted(false);
    try {
      if (fromCand) await candMutate();
      else { setSize(1); await mutate(undefined, { revalidate: true }); }
    } finally {
      setIsRetrying(false);
    }
  };

  const rawJobs = useMemo(() => (data ? data.flatMap((page) => (page && Array.isArray(page.jobs) ? page.jobs : [])) : []), [data]);

  // Keep the last successfully loaded feed in memory and sessionStorage when fresh fetch fails or retries
  const fallbackFeed = useMemo(() => {
    if (rawJobs.length > 0) return null;
    return loadLastFeed(feedKey) || loadLastFeed();
  }, [rawJobs.length, feedKey]);

  const effectiveRawJobs = useMemo(() => {
    if (rawJobs.length > 0) return rawJobs;
    if (fallbackFeed && Array.isArray(fallbackFeed.jobs)) {
      return fallbackFeed.jobs;
    }
    return [];
  }, [rawJobs, fallbackFeed]);

  // One estimate per job: from the candidates themselves, else POST /v1/matches/estimate for the loaded postings (signed in only).
  const rawIds = useMemo(() => effectiveRawJobs.map((j) => j.id), [effectiveRawJobs]);
  const fetchedEstimates = useEstimates(rawIds, Boolean(session) && !fromCand && !allJobs);
  const estimateOf = useMemo<Record<string, Estimate>>(
    () => (allJobs ? {} : fromCand ? Object.fromEntries(candidates.map((c) => [c.job.id, c])) : fetchedEstimates),
    [allJobs, fromCand, candidates, fetchedEstimates]
  );
  // An AI score the estimate sources carry counts as the job's evaluation; estimateOf also keeps the estimate for side-by-side display.
  const estEvaluations = useMemo(
    () => Object.fromEntries(Object.entries(estimateOf).filter(([, e]) => typeof e.score === 'number').map(([id, e]) => [id, fromServerMatch({ job: { id }, score: e.score as number, reason: '', scored_at: '', verdict: e.verdict ?? undefined })])),
    [estimateOf]
  );
  // An AI read written before the profile last changed describes the old profile: the score stays, its text goes until the job is read again.
  const current = useCallback((e: JobEvaluation | undefined) => (e && e.reason && profile.updatedAt && e.evaluatedAt && e.evaluatedAt < profile.updatedAt ? { ...e, reason: '', matches: [], gaps: [] } : e), [profile.updatedAt]);
  const evaluationOf = useCallback((job: Job) => (allJobs ? undefined : current(evaluations[job.id]) ?? estEvaluations[job.id]), [allJobs, evaluations, estEvaluations, current]);
  const scoreOf = useCallback((job: Job) => shownScore(evaluationOf(job), estimateOf[job.id]), [evaluationOf, estimateOf]);

  const { hidden: hiddenJobs } = useHiddenJobs();
  const jobs = useMemo(() => {
    const all = fromCand ? candidates.map((c) => c.job) : effectiveRawJobs;
    const base = SELFHOST && hiddenJobs.size ? all.filter((j) => !hiddenJobs.has(j.id)) : all; // self-host: "Hide this job"

    // Best shown score first (the AI score, else the estimate the row displays); unscored postings follow in the API's order.
    // Not the ranked list: the API already orders it (shown score, AI score first, plus freshness and company type), and re-sorting
    // here by the bare score put month-old postings above equal-fit new ones.
    if (allJobs || fromCand) return base;
    return sortByShownScore(base, scoreOf);
  }, [fromCand, allJobs, sort, candidates, effectiveRawJobs, scoreOf, hiddenJobs]);

  // AI-review view: the ranked list is sorted and filtered by the server (candFilters); any other list does it over the loaded rows.
  const reviewedCount = useMemo(() => jobs.filter((j) => evaluations[j.id]).length, [jobs, evaluations]);
  const shownJobs = useMemo(() => {
    if (fromCand) return jobs;
    let list = aiOnly ? jobs.filter((j) => evaluations[j.id]) : jobs;
    const when = (j: Job) => Date.parse(j.posted_at || j.created_at || '') || 0;
    const by: Partial<Record<SortKey, (a: Job, b: Job) => number>> = {
      ai: (a, b) => (evaluations[b.id]?.score ?? -1) - (evaluations[a.id]?.score ?? -1), // stable: unreviewed keep list order after the reviewed
      newest: (a, b) => when(b) - when(a),
    };
    return by[sort] ? [...list].sort(by[sort]) : list;
  }, [fromCand, jobs, evaluations, aiOnly, sort]);
  // Bulk selection (ids, capped); ids no longer in the list drop out of the count.
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const pickedJobs = useMemo(() => jobs.filter((j) => pickedIds.has(j.id)), [jobs, pickedIds]);
  const toggleJob = useCallback((job: Job, on: boolean) => setPickedIds((s) => {
    const n = new Set(s);
    if (!on) n.delete(job.id);
    else n.add(job.id);
    return n;
  }), []);
  const canBulk = Boolean(session) && hasProfile;
  const [rankedLocal, setRankedLocal] = useState(false);
  const ranked = !allJobs && (rankedLocal || candPages?.[0]?.mode === 'exact');

  // Fetch the description renderer on the first row hover or focus (not for every visitor, not on Save-Data); opening a posting loads it anyway.
  const prefetchMarkdown = useCallback(() => { if (!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData) void import('../components/Markdown'); }, []);
  const rowQuery = useMemo(() => { const q = searchParams.toString(); return q ? '?' + q : ''; }, [searchParams]);

  // The one count: the search response's total. A ranked (candidate) list carries none, so it asks the same search for just the count.
  const storedTotal = fromCand ? candPages?.[0]?.total : undefined;
  const hasStoredTotal = typeof storedTotal === 'number';
  const { data: countData } = useSWR<JobsResponse>(fromCand && !hasStoredTotal ? countUrl(filters) : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const countSource = fromCand ? (hasStoredTotal ? undefined : countData) : (data?.[0] || fallbackFeed || undefined);
  // A stored ranked list counts itself (the same rows as the list); the search count stands in for lists that do not.
  const countryRank = candPages?.[0]?.rank?.country;
  const total = hasStoredTotal ? storedTotal : countSource?.total;
  // How the count reads: capped, estimated, and how deep this caller can page (API `applied.max_depth`, else `max_depth`).
  const countHead = hasStoredTotal ? candPages?.[0] : countSource;
  const countMeta = { capped: hasStoredTotal ? false : countSource?.total_capped, estimated: countHead?.total_estimated, depth: countHead?.applied?.max_depth ?? (countHead as JobsResponse | undefined)?.max_depth, loaded: jobs.length };
  const dropped = (data?.[0]?._k === feedKey ? data[0].applied?.dropped_filters : undefined) ?? candPages?.[0]?.applied?.dropped_filters;
  const aiMin = sort === 'ai' && fromCand ? candPages?.[0]?.min_score : undefined;
  // An extra country being ranked: look again every few seconds until its list is ready.
  const countryBusy = countryRank?.state === 'running';
  usePoll(countryBusy, async () => { await candMutate(undefined, { revalidate: true }); });
  const last = data?.[data.length - 1];
  const isLoadingInitialData = candPending || (!fromCand && !data && !error);
  const isLoadingMore = isLoadingInitialData || (fromCand ? candLoadingMore : size > 0 && data !== undefined && typeof data[size - 1] === 'undefined');
  // Only promise a resume step to someone who has one; no fake completion, the block just goes when data arrives.
  const loadSteps = allJobs ? ['Fetching fresh postings', 'Applying your filters'] : ['Fetching fresh postings', profileReady ? 'Reading your resume and skills' : 'Reading your preferences', profileReady ? 'Matching and ranking for you' : 'Matching with your preferences'];
  const isEmpty = !isLoadingInitialData && !error && jobs.length === 0;
  // Self-host: For you is rebuilt as crawls add jobs, so an empty list is usually one being built.
  const forYouEmpty = SELFHOST && mode === 'matches' && fromCand && !hasActiveFilters
    ? forYouEmptyText(candPages?.[0]?.rank) : null;
  usePoll(isEmpty && !!forYouEmpty, async () => { await candMutate(undefined, { revalidate: true }); });
  const isReachingEnd = isEmpty || (fromCand ? candLast?.has_more !== true : last?.has_more === false);
  // The API stopped this search at the caller's result cap (100 for everyone).
  const capped = !fromCand && last?.capped ? last : null;
  const dailyLimit = error instanceof ApiError && error.daily;
  // How the words matched (the API's `search`): only for the search on screen, not a page kept from the previous one.
  const notice = searchNotice(data?.[0]?._k === feedKey ? data[0].search : undefined);
  // For you with nothing found: a profile work mode that clashes with the workplace filter goes first.
  const conflict = mode === 'matches' ? profileConflict(searchParams, profile.workMode) : null;
  const relaxations = [...(conflict ? [conflict] : []), ...emptyRelaxations(searchParams)];
  const trySearch = (q: string) => { track('search', { has_query: Boolean(q) }); const n = new URLSearchParams(searchParams); n.set('q', q); n.delete('job'); setSearchParams(n); };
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
    if (!root || !target || isReachingEnd || error) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (fromCand) { if (!candValidating && !candError) setCandSize((n) => n + 1); }
        else if (!isLoadingMore && !isValidating && !stale) setSize((s) => s + 1);
      },
      { root, rootMargin: '0px 0px 1600px 0px' }
    );
    io.observe(target);
    return () => io.disconnect();
  }, [isReachingEnd, isLoadingMore, isValidating, stale, error, setSize, setCandSize, candValidating, candError, rawJobs.length, fromCand, jobs.length]);

  // Put the list back where this feed was left once enough pages have loaded to reach it, on mount, on a filter change
  // (a different feed, so usually the top) and when a phone closes a posting and the list shows again.
  const scrollKey = `${mode}?${feedKey}`;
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
  const selectedJob = candidateJob;
  const linkGone = !selectedJob && linkedError instanceof ApiError && (linkedError.status === 404 || linkedError.status === 400);
  const detailOpen = Boolean(selectedJobId);
  useNoIndex(linkGone);

  const isShowingCachedFallback = jobs.length > 0 && (Boolean(fallbackFeed) || Boolean(error) || isAutoRetrying);
  const showingCachedNote = isShowingCachedFallback && (Boolean(error) || isAutoRetrying)
    ? isSearchUnavailable
      ? retriesExhausted
        ? 'Showing the last loaded jobs. Search is busy right now, try again shortly.'
        : 'Showing the last loaded jobs. Search is busy, retrying...'
      : retriesExhausted
      ? 'Showing the last loaded jobs. The site is busy right now, try again shortly.'
      : 'Showing the last loaded jobs, refreshing...'
    : null;

  const summary = isLoadingInitialData
    ? 'Loading'
    : stale
    ? 'Searching'
    : failedEmpty
    ? dailyLimit
      ? 'Daily limit reached'
      : isSearchUnavailable
      ? isAutoRetrying
        ? 'Search is busy, retrying...'
        : 'Search is busy'
      : isRetryable
      ? isAutoRetrying
        ? 'Busy right now, retrying...'
        : 'Site busy'
      : 'Feed unavailable'
    : total !== undefined
    ? allJobs ? countLine(total, countMeta, `${total === 1 ? 'job' : 'jobs'}, newest first`) : countLine(total, countMeta, total === 1 ? 'match' : 'matches')
    : allJobs
    ? 'All jobs, newest first'
    : !hasActiveFilters
    ? 'Latest postings'
    : fromCand
    ? 'Ranked for you'
    : 'Matching postings';

  // Sort menu: right of the Jobs / For you tabs (For you only; Jobs is always newest first).
  const canAi = Boolean(session) && hasProfile && (fromCand || reviewedCount > 0);
  const sortMenu = allJobs ? null : (
    <SortMenu
      sort={sort}
      onSort={(k) => {
        if (!isUnsignedDefault) setUserSort(k);
      }}
      aiOnly={aiOnly}
      onAiOnly={setAiOnly}
      canAi={canAi}
      disableBest={isUnsignedDefault}
    />
  );

  // Signed in with a profile, bare /jobs opens For you; the Jobs tab (link state) and any query or filter keep the public list.
  if (mode === 'all' && !pathId && !searchParams.toString() && session && hasProfile && hasDefaults && !(location.state as { jobsTab?: boolean } | null)?.jobsTab) return <Navigate to="/matches" replace />;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <Onboarding />
      <div className="mx-auto flex w-full max-w-[1760px] flex-1 min-h-0 flex-col gap-6 px-4 pt-6 pb-4 sm:px-6 md:pt-8 md:pb-8 xl:px-10">
        <div className={cn("has-[>:empty]:hidden", detailOpen && "hidden lg:block")}>
          <JobsToolbar
            servedCountry={searchParams.get('country') ? undefined : (data?.[0]?.country || implicitCountry || undefined)}
            servedSource={data?.[0]?.country ? data[0].country_source : (place.country ? 'profile' : implicitCountry ? 'ip' : 'ip')}
            implicitCountry={implicitCountry}
            ignored={data?.[0]?.parsed?.ignored}
            resultSummary={summary}
            filtersOpen={filtersOpen}
            onFiltersOpenChange={setFiltersOpen}
            isAutoRetrying={isAutoRetrying}
            isRetrying={isRetrying}
            retriesExhausted={retriesExhausted}
            onRetry={handleRetry}
          />
        </div>
        {/* One resume prompt at a time: on a phone the list carries it, from lg up the posting's Draft panel does. */}
        <ResumeHint className={cn('-mt-2 lg:hidden', detailOpen && 'hidden')} to="/profile#resume" message="Add your resume to get AI match scores." actionLabel="Add resume" onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))} />

        <div className="flex flex-1 min-h-0 gap-8">
            {/* List */}
            <section aria-label="Job postings" className={cn('min-h-0 w-full flex-col lg:flex lg:w-[400px] xl:w-[440px] lg:shrink-0', detailOpen ? 'hidden' : 'flex')}>
              {/* Phones show the list alone: it needs a heading (from lg the posting has its own). */}
              <h1 className="sr-only lg:hidden">{mode === 'matches' ? 'Jobs for you' : 'Jobs'}</h1>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-card">
              <div className="flex items-center gap-1 border-b border-border px-3">
                {([['all', '/jobs', 'Jobs'], ['matches', '/matches', 'For you']] as const).map(([m, to, label]) => (
                  <Link key={m} to={to + (searchParams.toString() ? '?' + searchParams.toString() : '')} replace state={m === 'all' ? { jobsTab: true } : undefined} aria-current={mode === m ? 'page' : undefined} className={cn('-mb-px border-b-2 px-2.5 py-2.5 text-sm font-medium', mode === m ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{label}</Link>
                ))}
                <span className="ml-auto [&_button]:h-auto [&_button]:border-transparent [&_button]:bg-transparent [&_button]:px-2.5 [&_button]:py-2.5 [&_button]:rounded-none [&_button]:font-medium [&_button]:-mr-2.5">{sortMenu}</span>
              </div>
              {canBulk && pickedJobs.length > 0 ? (
                <BulkEvaluateBar picked={pickedJobs} page={shownJobs} onPick={(js) => setPickedIds(new Set(js.map((j) => j.id)))} onClear={() => setPickedIds(new Set())} />
              ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-2">
                <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite" title={ranked ? 'All matching jobs ranked' : undefined}>
                  {ranked && <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />}
                  {summary}
                </p>
                {session && hasProfile && !allJobs && (
                  <>
                  <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                  </div>
                  <RankAllControl className="ml-auto empty:hidden has-[[role=progressbar]]:w-full" country={countryRank} countryName={countryRank ? countryName(countryRank.code) : undefined} total={hasStoredTotal ? storedTotal : undefined} mode={candPages?.[0]?.mode} onRanked={setRankedLocal} onReady={() => { void candMutate(undefined, { revalidate: true }); }} />
                  </>
                )}
              </div>
              )}
              <div ref={scrollRef} onScroll={rememberScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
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

                {showingCachedNote && (
                  <div role="status" className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <RefreshCw className={cn("size-3 shrink-0", (isAutoRetrying || isRetrying || isValidating) && "animate-spin")} />
                      {showingCachedNote}
                    </span>
                    <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground" onClick={handleRetry} disabled={isRetrying}>
                      Try again
                    </Button>
                  </div>
                )}

                {notice?.line && (
                  <p role="status" className="border-b border-border px-4 py-2.5 text-sm text-muted-foreground">{notice.line}</p>
                )}

                {dropped && dropped.length > 0 && (
                  <p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Not applied: {dropped.join(', ')}.</p>
                )}

                {typeof aiMin === 'number' && (
                  <p role="status" className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
                    AI score sort shows only jobs scored {aiMin}+.
                    <button type="button" onClick={() => setUserSort('best')} className="text-foreground underline underline-offset-4 cursor-pointer">Back to Best match</button>
                  </p>
                )}

                {rankingPreparing && (
                  <p role="status" className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Your ranking is still being prepared. It improves as jobs are indexed.</p>
                )}

                {failedEmpty && dailyLimit && <QuotaNotice className="px-5 py-6" />}

                {failedEmpty && !dailyLimit && (
                  <EmptyState
                    icon={<AlertCircle />}
                    title={
                      isSearchUnavailable
                        ? isAutoRetrying
                          ? 'Search is busy, retrying...'
                          : 'Search is busy right now'
                        : isRetryable
                        ? isAutoRetrying
                          ? 'Busy right now, retrying...'
                          : 'The site is busy right now'
                        : 'The job feed is not reachable'
                    }
                    body={
                      isSearchUnavailable
                        ? isAutoRetrying
                          ? (error instanceof ApiError && error.serverMessage ? error.serverMessage : 'Search is busy right now, retrying...')
                          : (error instanceof ApiError && error.serverMessage ? error.serverMessage : 'Search is busy right now. Please try again shortly.')
                        : isRetryable
                        ? isAutoRetrying
                          ? (error instanceof ApiError && error.serverMessage ? error.serverMessage : 'Busy right now, retrying...')
                          : (error instanceof ApiError && error.serverMessage ? error.serverMessage : 'The site is busy right now. Please try again shortly.')
                        : (error.message || 'The service may be restarting. Try again in a moment.')
                    }
                    action={
                      <>
                        <Button variant="primary" onClick={handleRetry} disabled={isRetrying}>
                          <RefreshCw className={isRetrying || isAutoRetrying ? 'animate-spin' : ''} />
                          {isRetrying ? 'Connecting' : 'Try again'}
                        </Button>
                        {hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>}
                      </>
                    }
                  />
                )}

                {isEmpty && forYouEmpty && (
                  <EmptyState
                    icon={<Loader2 className="animate-spin" />}
                    title={forYouEmpty.title}
                    body={forYouEmpty.body}
                  />
                )}

                {isEmpty && !forYouEmpty && (
                  <EmptyState
                    icon={<Search />}
                    title="No postings match"
                    body={notice?.suggestions.length ? 'Try one of these instead:' : conflict ? conflict.text : relaxations.length ? `The most restrictive filter is ${relaxations[0].label.replace(/^Remove /, '')}. Remove it to widen the search.` : hasActiveFilters ? 'Remove a word or widen the filters.' : 'The feed is empty right now. Check back soon.'}
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        {notice?.suggestions.map((q) => <Button key={q} onClick={() => trySearch(q)}>{q}</Button>)}
                        {relaxations.map((x) => <Button key={x.label} onClick={() => setSearchParams(x.without(searchParams))}>{x.label}</Button>)}
                        {hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>}
                      </div>
                    }
                  />
                )}

                {mode === 'matches' && fromCand && (
                  <NextSteps ready={ranked && !rankingPreparing && !countryBusy && !isLoadingInitialData && !stale && shownJobs.length > 0} job={sort === 'best' ? shownJobs[0] : undefined} />
                )}

                {shownJobs.length > 0 && !isLoadingInitialData && (
                  <ul className={cn(stale && 'opacity-60 transition-opacity')} aria-busy={stale || undefined} onPointerOver={prefetchMarkdown} onFocus={prefetchMarkdown}>
                    {shownJobs.map((job) => (
                      <JobRow key={job.id} selecting={pickedIds.size > 0} checked={pickedIds.has(job.id)} onCheck={canBulk ? toggleJob : undefined} estimate={estimateOf[job.id]} evaluation={evaluationOf(job)} job={job} selected={selectedJob?.id === job.id} hasProfile={hasProfile && !allJobs} href={(mode === 'matches' ? '/matches/' : '/jobs/') + job.id + rowQuery} onSelect={handleSelectJob} />
                    ))}
                    {!isReachingEnd && !error && !fromCand && <LoadingMore />}
                  </ul>
                )}
                <div ref={sentinelRef} aria-hidden="true" className="h-px" />

                {fromCand && candLast?.has_more && (
                  <div className={candError ? 'flex justify-center p-3' : undefined}>
                    {candError ? (
                      <Button size="sm" onClick={() => candMutate()} disabled={candValidating}>Try again</Button>
                    ) : <ul><LoadingMore /></ul>}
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
              </div>
            </section>

            {/* Reading pane */}
            {selectedJob ? (
              <section aria-label="Job details" className={cn('min-h-0 min-w-0 flex-1', detailOpen ? 'block' : 'hidden lg:block')}>
                <ReadingPane key={selectedJob.id} chosen={Boolean(selectedJobId)} forYou={false} estimate={estimateOf[selectedJob.id]} evaluation={current(evaluations[selectedJob.id]) ?? evaluationOf(selectedJob)} job={selectedJob} onBack={() => setJob(null)} />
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
