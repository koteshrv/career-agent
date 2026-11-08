import { BETA_FREE } from '../lib/beta';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams, useParams, useNavigate, useLocation } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { Sparkles, Upload, UserRound, Search, AlertCircle, RefreshCw, Square, ArrowLeft, SearchX, X } from 'lucide-react';
import { appliedFilters, SOURCE_LABEL } from '../lib/appliedFilters';
import { countryName } from '../lib/countries';
import { isPaidPlan } from '../lib/saas/limits';
import { fromServerMatch, useEvaluations } from '../lib/evaluations';
import { usePins } from '../lib/foryou';
import { jobsParams, excludeTerms, profilePlace, placeRank, openToAllows } from '../lib/jobQuery';
import { useProfileReadyForAi, useSearchDefaults, useStoredProfile } from '../lib/profileStorage';
import { useEvaluationRun, startRun, stopRun, clearRun, isRunning } from '../lib/evaluationRun';
import type { Job, JobDetailResponse, JobsResponse } from '../lib/api';
import { defaultCountry } from '../lib/defaultCountry';
import { shownScore, sortByShownScore } from '../lib/shownScore';
import { fetcher, ApiError, DEFAULT_FEED_URL, defaultFeedFetcher } from '../lib/api';
import { cachedFetcher, swrFetch } from '../lib/pageCache';
import { JobRow, JobRowSkeleton } from '../components/JobRow';
import { passes, FILTER_KEYS } from '../lib/searchFilters';
import { Onboarding } from '../components/Onboarding';
import { AiWorking } from '../components/AiWorking';
import { Skeleton } from '../components/ui/skeleton';
import { JobsToolbar } from '../components/JobsToolbar';
import { ReadingPane } from '../components/ReadingPane';
import { Button } from '../components/ui/button';
import { Popover } from '../components/ui/popover';
import { EmptyState } from '../components/ui/empty-state';
import { cn } from '../lib/utils';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { useAuth, useEntitlement } from '../context/AuthContext';
import { saas, type Candidate, type CandidatesResponse, type ServerMatch } from '../lib/saas/client';
import { useEstimates } from '../lib/saas/estimates';
import type { Estimate } from '../lib/matchEstimate';
import { useAiGate } from '../lib/saas/flags';
import { ResumeFirst } from '../components/ResumeFirst';
import { QuotaNotice, ResultCapNotice } from '../components/QuotaNotice';

const PAGE_SIZE = 50;
/** The list's scroll offset per feed (mode + filters) for this tab: back, or the tab bar, returns to the same row. */
const feedScroll = new Map<string, number>();


/** Jobs (`all`) is the whole feed with the user's own filters. For you (`matches`) searches with the profile's defaults and can triage with AI. */
export function Home({ mode }: { mode: 'all' | 'matches' }) {
  const { id: pathId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const matches = mode === 'matches';
  // The account's search defaults and profile (signed out: empty), so For you is the same list on every device.
  const defaults = useSearchDefaults();
  const profile = useStoredProfile();
  const hasDefaults = Boolean(defaults.roles || defaults.keywords);
  // For you looks where the profile says the user works (cities, country, remote) and lists abroad last.
  const place = useMemo(() => profilePlace(profile, defaults), [profile, defaults]);
  const evaluations = useEvaluations();
  const run = useEvaluationRun();
  const { creditsLeft } = useEntitlement('ai_evaluate');
  const pins = usePins();
  const [isRetrying, setIsRetrying] = useState(false);
  const { session } = useAuth();
  const evaluateGate = useAiGate('ai_evaluate');
  // Signing in (or upgrading) comes first; the resume prompt is for someone who could run the evaluation now.
  const profileReady = useProfileReadyForAi();
  const hasProfile = Boolean(profileReady || profile.skills?.length);
  const needsResume = !profileReady && evaluateGate === 'ok';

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

  // For you (signed in, with search defaults) lists the server's ranking of the profile (GET /v1/matches/candidates), best
  // first, with the toolbar's search and filters applied server-side. Each page asks for the next offset. Signed out,
  // an error, or an empty unfiltered list: the Pro list of scored matches below, else the old search.
  const [showBelow, setShowBelow] = useState(false);
  const candFilters = { below_min: showBelow ? 20 : undefined, q: filters.q, company: filters.company, country: filters.country, workplace: filters.workplace, date: filters.date };
  const candQuery = JSON.stringify(candFilters);
  // The Jobs list uses the same server ranking when signed in with a profile, so a reload shows the same order; filters the
  // ranking cannot apply (city, seniority, hidden, anywhere) fall back to the latest-first search.
  const candActive = Boolean(session) && hasDefaults && (geoDone || Boolean(searchParams.get('country')) || filters.anywhere) && (matches || (!extraKey && !filters.anywhere));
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
  // "Show them" adds the best candidates under the profile's minimum score (first page's below_min) after the rest.
  const candidates = useMemo<Candidate[]>(() => (candPages ? [...candPages.flatMap((p) => p?.candidates ?? []), ...(showBelow ? candPages[0]?.below_min ?? [] : [])] : []), [candPages, showBelow]);
  const hiddenBelow = showBelow ? 0 : candPages?.[0]?.hidden_below_min ?? 0;
  const candLast = candPages?.[candPages.length - 1];
  const candPending = candActive && !candPages && !candError;
  const candFailed = Boolean(candError) && candidates.length === 0;
  const fromCand = candActive && !candFailed && !candPending && (candidates.length > 0 || hasActiveFilters || hiddenBelow > 0);
  const rankingPreparing = fromCand && candPages?.[0]?.mode === 'keyword' && !hasActiveFilters;
  const candLoadingMore = candActive && candSize > 0 && candPages !== undefined && typeof candPages[candSize - 1] === 'undefined';

  // On Pro, when the ranking above is unusable, For you lists what the server's background matching scored (GET /v1/matches).
  // Other plans, an empty list (nothing scored yet) or an error: the search below, ranked by the account's scores
  // (GET /v1/scores, which also holds every Evaluate with AI result).
  const { data: serverData, error: serverError, setSize: setServerSize, isValidating: serverValidating } = useSWRInfinite<{ matches: ServerMatch[] }>(
    (_i, prev: { matches: ServerMatch[] } | null) => {
      if (!matches || !isPaidPlan(session?.subscription.plan) || candPending || fromCand) return null;
      if (prev && prev.matches.length < PAGE_SIZE) return null;
      return ['v1/matches', prev?.matches[prev.matches.length - 1]?.scored_at ?? ''];
    },
    ([, before]: [string, string]) => saas().listMatches({ limit: PAGE_SIZE, before: before || undefined }),
    { revalidateFirstPage: false, revalidateOnFocus: false, shouldRetryOnError: false }
  );
  const serverMatches = useMemo(() => (fromCand ? [] : serverData?.flatMap((p) => p.matches ?? []) ?? []), [serverData, fromCand]);
  const fromServer = fromCand || serverMatches.length > 0;
  const serverPending = candPending || (matches && isPaidPlan(session?.subscription.plan) && !fromCand && !serverData && !serverError);
  const matchEvaluations = useMemo(() => Object.fromEntries(serverMatches.map((m) => [m.job.id, fromServerMatch(m)])), [serverMatches]);

  // Pinned postings that the search did not bring in are fetched by id.
  const [pinnedJobs, setPinnedJobs] = useState<Job[]>([]);
  useEffect(() => {
    if (!matches || pins.length === 0) {
      setPinnedJobs([]);
      return;
    }
    let alive = true;
    Promise.all(pins.map((id) => fetcher(`/v1/jobs/${id}?from=matches`).then((d) => (d as JobDetailResponse).job).catch(() => null))).then((list) => {
      if (alive) setPinnedJobs(list.filter((j): j is Job => Boolean(j)));
    });
    return () => {
      alive = false;
    };
  }, [matches, pins]);
  // For you without search defaults has nothing to search for; only hand-picked postings show.
  const nothingToMatch = matches && !hasDefaults;
  // Signed in with no resume or profile yet: the first step is the resume, not search defaults.
  const noProfile = Boolean(session) && !profileReady;

  const selectedJobId = pathId || searchParams.get('job') || '';
  const baseParams = jobsParams(mode, filters, defaults, place);
  const baseKey = baseParams.toString();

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
  const defaultFeed = !matches && !baseKey;
  // Each page starts where the last one ended, so this works whether the API serves 20 or 50 per page.
  const getKey = (_pageIndex: number, prev: JobsResponse | null) => {
    if (nothingToMatch || serverPending || fromServer) return null;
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
  const needsCountry = !matches && !implicitCountry && !geoDone && !searchParams.get('country') && !filters.anywhere;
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
  const applied = useMemo(() => appliedFilters(searchParams, impliedCountry), [searchParams, impliedCountry]);

  const rawJobs = useMemo(() => (data ? data.flatMap((page) => (page && Array.isArray(page.jobs) ? page.jobs : [])) : []), [data]);
  // One estimate per job: from the candidates themselves, else POST /v1/matches/estimate for the loaded postings (signed in only).
  const rawIds = useMemo(() => rawJobs.map((j) => j.id), [rawJobs]);
  const fetchedEstimates = useEstimates(rawIds, Boolean(session) && !fromCand);
  const estimateOf = useMemo<Record<string, Estimate>>(
    () => (fromCand ? Object.fromEntries(candidates.map((c) => [c.job.id, c])) : fetchedEstimates),
    [fromCand, candidates, fetchedEstimates]
  );
  // An AI score the estimate sources carry counts as the job's evaluation.
  const estEvaluations = useMemo(
    () => Object.fromEntries(Object.entries(estimateOf).filter(([, e]) => typeof e.score === 'number').map(([id, e]) => [id, fromServerMatch({ job: { id }, score: e.score as number, reason: '', scored_at: '', verdict: e.verdict ?? undefined })])),
    [estimateOf]
  );
  const evaluationOf = useCallback((job: Job) => matchEvaluations[job.id] ?? evaluations[job.id] ?? estEvaluations[job.id], [matchEvaluations, evaluations, estEvaluations]);
  const scoreOf = useCallback((job: Job) => shownScore(evaluationOf(job), estimateOf[job.id]), [evaluationOf, estimateOf]);
  const excludes = useMemo(() => (matches ? excludeTerms(defaults) : []), [matches, defaults]);
  // For you re-applies title exclusions and "Open to" here, for API versions that ignore `exclude`, `remote` or a second `country`.
  const keep = useCallback(
    (j: Job) => !excludes.some((t) => j.title.toLowerCase().includes(t)) && (!place.openTo || openToAllows(j, place.openTo)),
    [excludes, place]
  );

  const jobs = useMemo(() => {
    if (fromCand) return candidates.map((c) => c.job);
    if (fromServer) return serverMatches.map((m) => m.job);
    if (!matches) {
      const listed = excludes.length ? rawJobs.filter((j) => !excludes.some((t) => j.title.toLowerCase().includes(t))) : rawJobs;
      const shown = extraParams.size ? listed.filter((j) => passes(j, extraParams)) : listed;
      // Best shown score first (the AI score, else the estimate the row displays); unscored postings follow in the API's order.
      return sortByShownScore(shown, scoreOf);
    }
    const list = rawJobs.filter(keep);
    // Hand-picked postings join the search results; evaluated postings float to the top by score, then the
    // user's own cities, then the rest of their country, abroad last.
    const seen = new Set(list.map((j) => j.id));
    const merged = [...pinnedJobs.filter((j) => !seen.has(j.id)), ...list];
    return merged.sort((a, b) => (scoreOf(b) ?? -1) - (scoreOf(a) ?? -1) || placeRank(b, place) - placeRank(a, place));
  }, [rawJobs, excludes, matches, extraParams, scoreOf, pinnedJobs, fromCand, candidates, fromServer, serverMatches, place, keep]);

  // Fetch the description renderer once a list is on screen, so the first posting opens without a chunk wait.
  const haveRows = rawJobs.length > 0;
  useEffect(() => {
    if (!haveRows) return;
    const t = setTimeout(() => void import('../components/Markdown'), 800);
    return () => clearTimeout(t);
  }, [haveRows]);

  const total = fromServer ? undefined : data?.[0]?.total;
  const last = data?.[data.length - 1];
  const serverLast = serverData?.[serverData.length - 1];
  const isLoadingInitialData = serverPending || (!fromServer && !nothingToMatch && !data && !error);
  const isLoadingMore = isLoadingInitialData || (fromCand ? candLoadingMore : fromServer ? serverValidating : size > 0 && data !== undefined && typeof data[size - 1] === 'undefined');
  // Only promise a resume step to someone who has one; no fake completion, the block just goes when data arrives.
  const loadSteps = ['Fetching fresh postings', profileReady ? 'Reading your resume and skills' : 'Reading your preferences', profileReady ? 'Matching and ranking for you' : 'Matching with your preferences'];
  const isEmpty = !isLoadingInitialData && !error && jobs.length === 0;
  const isReachingEnd = isEmpty || (fromCand ? candLast?.has_more !== true : fromServer ? (serverLast?.matches.length ?? 0) < PAGE_SIZE : last?.has_more === false);
  // The API stopped this search at the caller's result cap (20 signed out, 200 Free, 400 Pro).
  const capped = !fromServer && last?.capped ? last : null;
  const dailyLimit = error instanceof ApiError && error.daily;
  // An error on a later page keeps the postings already loaded; only an error with nothing to show replaces the list.
  const failedEmpty = Boolean(error) && jobs.length === 0;
  // The unfiltered feed stops at the API's shallow depth; say so instead of implying that is everything.
  const shallowEnd = isReachingEnd && !matches && !hasActiveFilters && rawJobs.length >= 20;

  // Infinite scroll: a sentinel well below the fold asks for the next page before the user reaches it.
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!root || !target || isReachingEnd || error || fromCand) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !isLoadingMore && !isValidating && !stale) (fromServer ? setServerSize : setSize)((s) => s + 1);
      },
      { root, rootMargin: '0px 0px 1600px 0px' }
    );
    io.observe(target);
    return () => io.disconnect();
  }, [isReachingEnd, isLoadingMore, isValidating, stale, error, setSize, rawJobs.length, fromServer, fromCand, setServerSize, jobs.length]);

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
  // From For you, ?from=matches: the API does not count a posting the account's matches already list.
  const { data: linkedData, error: linkedError } = useSWR<JobDetailResponse>(selectedJobId ? `/v1/jobs/${selectedJobId}${matches ? '?from=matches' : ''}` : null, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const selectedJob = selectedJobId ? listed || linkedData?.job || null : jobs[0] ?? null;
  const linkGone = !selectedJob && linkedError instanceof ApiError && (linkedError.status === 404 || linkedError.status === 400);
  const detailOpen = Boolean(selectedJobId);

  const scoredHere = useMemo(() => jobs.filter((j) => evaluationOf(j)).length, [jobs, evaluationOf]);
  // With a total (current API) the ceiling is exact; without one the runner pages until it finds enough.
  const available = Math.max(0, (total ?? (isReachingEnd ? jobs.length : 10_000)) - scoredHere);
  const running = isRunning();
  const evalBtnRef = useRef<HTMLButtonElement>(null);
  const [evalOpen, setEvalOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const presets = [20, 50, 100].filter((n) => n < available);
  const [picked, setChoice] = useState<number | 'all' | 'custom'>(20);
  // A preset that no longer fits (fewer unscored postings than it) falls back to the largest that does, or All.
  const choice: number | 'all' | 'custom' =
    picked === 'custom' || picked === 'all' || presets.includes(picked) ? picked : presets.length ? presets[presets.length - 1] : 'all';
  const chosen = Math.max(0, Math.min(available, choice === 'all' ? available : choice === 'custom' ? parseInt(custom, 10) || 0 : choice));
  const begin = () => {
    setEvalOpen(false);
    clearRun();
    startRun(baseParams, chosen, pinnedJobs, keep);
  };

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
    : !matches && !hasActiveFilters
    ? 'Latest postings'
    : `${jobs.length.toLocaleString()}${isReachingEnd ? '' : '+'} ${jobs.length === 1 ? 'posting' : 'postings'}`;

  const runStatus =
    run.phase === 'done'
      ? [`${run.scored.toLocaleString()} scored`, run.skipped ? `${run.skipped} had no description` : '', run.failure ? `stopped: ${run.failure}` : ''].filter(Boolean).join(' · ')
      : null;

  const pill = (active: boolean) =>
    cn(
      'h-8 rounded-xs border px-2.5 text-sm tabular-nums transition-colors cursor-pointer',
      active ? 'border-foreground bg-muted text-foreground' : 'border-border-strong text-muted-foreground hover:text-foreground'
    );

  // Server matches are already scored; the in-browser batch run is for the fallback search.
  const evaluateControl = matches && !fromServer && jobs.length > 0 && (
    <div className="relative flex items-center gap-1.5">
      {running ? (
        <>
          <span className="inline-flex h-8 items-center gap-2 rounded-xs border border-border bg-muted px-3 text-sm tabular-nums text-foreground" aria-live="polite">
            <Sparkles className="size-4 animate-pulse" />
            {run.phase === 'collecting'
              ? `Finding postings ${run.found.toLocaleString()} of ${run.target.toLocaleString()}`
              : `Evaluated ${run.scored.toLocaleString()} of ${run.target.toLocaleString()}`}
          </span>
          <Button size="sm" onClick={stopRun} disabled={run.stopping} title="Finish the batch in progress, then stop">
            <Square />
            {run.stopping ? 'Stopping' : 'Stop'}
          </Button>
        </>
      ) : needsResume ? (
        <ResumeFirst size="sm" className="justify-end" />
      ) : (
        <>
          <UpgradeGate feature="ai_evaluate" size="sm">
          <Button
            ref={evalBtnRef}
            size="sm"
            variant="primary"
            disabled={available === 0}
            aria-haspopup="dialog"
            aria-expanded={evalOpen}
            onClick={() => setEvalOpen((o) => !o)}
          >
            <Sparkles />
            {available === 0 ? 'All evaluated' : 'Evaluate with AI'}
          </Button>
          </UpgradeGate>
          <Popover open={evalOpen} onClose={() => setEvalOpen(false)} anchorRef={evalBtnRef} align="end" className="w-80 p-4">
            <div role="dialog" aria-label="Evaluate postings with AI">
              <p className="text-sm font-medium text-foreground">How many postings?</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {total !== undefined ? `${available.toLocaleString()} of ${total.toLocaleString()} matches are not scored yet.` : 'Unscored postings from this search, newest first.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Number of postings">
                {presets.map((n) => (
                  <button key={n} type="button" role="radio" aria-checked={choice === n} onClick={() => setChoice(n)} className={pill(choice === n)}>
                    {n}
                  </button>
                ))}
                {available < 10_000 && (
                  <button type="button" role="radio" aria-checked={choice === 'all'} onClick={() => setChoice('all')} className={pill(choice === 'all')}>
                    All {available.toLocaleString()}
                  </button>
                )}
                <button type="button" role="radio" aria-checked={choice === 'custom'} onClick={() => setChoice('custom')} className={pill(choice === 'custom')}>
                  Custom
                </button>
              </div>
              {choice === 'custom' && (
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={available}
                  autoFocus
                  aria-label="Number of postings to evaluate"
                  value={custom}
                  placeholder={`1 to ${available.toLocaleString()}`}
                  onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ''))}
                  onKeyDown={(e) => e.key === 'Enter' && chosen > 0 && begin()}
                  className="mt-2 h-9 w-full rounded-xs border border-border-strong bg-card px-3 text-sm tabular-nums text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-foreground/10"
                />
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                {chosen > 0
                  ? BETA_FREE ? `Scores ${chosen.toLocaleString()} ${chosen === 1 ? 'posting' : 'postings'} against your profile. You can stop any time.` : `${chosen.toLocaleString()} ${chosen === 1 ? 'posting uses 1 job match evaluation' : `postings use up to ${chosen.toLocaleString()} job match evaluations`}, one per posting scored. You have ${creditsLeft.toLocaleString()} left${chosen > creditsLeft ? ', so the run stops when they run out' : ''}. Postings the AI cannot score are free. You can stop any time.`
                  : 'Pick how many to score.'}
              </p>
              <div className="mt-3 flex justify-end gap-2">
                <Button size="sm" onClick={() => setEvalOpen(false)}>Cancel</Button>
                <Button size="sm" variant="primary" disabled={chosen === 0} onClick={begin}>
                  Evaluate {chosen > 0 ? chosen.toLocaleString() : ''}
                </Button>
              </div>
            </div>
          </Popover>
        </>
      )}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <Onboarding />
      <div className="mx-auto flex w-full max-w-[1760px] flex-1 min-h-0 flex-col gap-6 px-4 pt-6 pb-4 sm:px-6 xl:px-10 md:pb-8">
        <div className={cn(detailOpen && 'hidden lg:block')}>
          <JobsToolbar
            servedCountry={searchParams.get('country') ? undefined : (data?.[0]?.country || implicitCountry || 'IN')}
            servedSource={data?.[0]?.country ? data[0].country_source : (place.country ? 'profile' : implicitCountry ? 'ip' : 'ip')}
           
            ignored={data?.[0]?.parsed?.ignored}
            compact={matches}
            resultSummary={summary}
            action={evaluateControl || null}
            note={
              matches ? (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {fromCand ? 'Ranked by your profile' : fromServer ? 'Scored by your account against your profile' : `${defaults.roles ? 'Matching your target roles' : 'Matching your keywords'}${place.cities.length ? ` in ${place.cities.slice(0, 3).join(', ')} first` : place.country === 'IN' ? ' in India' : ''} and postings you pin from Jobs`} (
                  <Link to="/profile#search-defaults" className="text-primary-text underline-offset-2 hover:underline">edit</Link>).
                  {hiddenBelow > 0 && (
                    <button type="button" onClick={() => setShowBelow(true)} className="ml-2 font-medium text-primary-text underline underline-offset-2 cursor-pointer">
                      {hiddenBelow.toLocaleString()} more below your minimum ({candPages?.[0]?.min_score ?? 70}) — show them
                    </button>
                  )}
                  {runStatus && <span className={cn('ml-2', run.failure ? 'text-destructive' : 'text-foreground')}>{runStatus}</span>}
                </p>
              ) : null
            }
          />
          {applied.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5" aria-label="Applied filters">
              {applied.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-card pl-2.5 pr-1 text-xs text-foreground"
                >
                  <span className="font-medium">{f.label}</span>
                  <span className="text-[11px] text-muted-foreground">{SOURCE_LABEL[f.source]}</span>
                  <Link
                    to="/profile#search-defaults"
                    className="text-[11px] text-primary-text underline-offset-2 hover:underline"
                  >
                    Edit
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      const next = f.without(searchParams);
                      next.delete('job');
                      setSearchParams(next);
                    }}
                    aria-label={`Remove ${f.label}`}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>


        {nothingToMatch && pinnedJobs.length === 0 && !fromServer && !serverPending ? (
          <EmptyState
            icon={<UserRound />}
            title={noProfile ? 'Start with your resume' : 'Batch evaluate matches with AI'}
            body={noProfile ? 'Upload your resume or add your skills and For you finds roles that fit them. Then score all of them against your profile in one batch with AI.' : 'Set up your search defaults and For you keeps finding matching roles. Then score all of them against your profile in one batch with AI.'}
            action={
              <>
                {noProfile ? (
                  <>
                    <UpgradeGate feature="ai_resume_import">
                      <Button variant="primary" onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))}>
                        <Upload />
                        Upload resume
                      </Button>
                    </UpgradeGate>
                    <Button asChild variant="secondary">
                      <Link to="/profile#summary">Add skills</Link>
                    </Button>
                  </>
                ) : (
                  <Button asChild variant="primary">
                    <Link to="/profile#search-defaults">Set search defaults</Link>
                  </Button>
                )}
                <Button asChild variant="secondary">
                  <Link to="/jobs">Browse jobs</Link>
                </Button>
              </>
            }
          />
        ) : (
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
                    body={hasActiveFilters ? 'Remove a keyword or widen the filters.' : matches ? 'Nothing matches your search defaults yet. Widen them in your profile.' : 'The feed is empty right now. Check back soon.'}
                    action={hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>}
                  />
                )}

                {jobs.length > 0 && !isLoadingInitialData && (
                  <ul className={cn(stale && 'opacity-60 transition-opacity')} aria-busy={stale || undefined}>
                    {jobs.map((job) => (
                      <JobRow key={job.id} estimate={estimateOf[job.id]} evaluation={evaluationOf(job)} job={job} selected={selectedJob?.id === job.id} hasProfile={hasProfile} href={(mode === 'matches' ? '/matches/' : '/jobs/') + job.id + (searchParams.toString() ? '?' + searchParams.toString() : '')} onSelect={handleSelectJob} />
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
                <ReadingPane key={selectedJob.id} forYou={matches} estimate={estimateOf[selectedJob.id]} evaluation={evaluationOf(selectedJob)} job={selectedJob} onBack={() => setJob(null)} />
              </section>
            ) : selectedJobId ? (
              <section aria-label="Job details" className="min-h-0 min-w-0 flex-1 rounded-md border border-border bg-card">
                {linkedError instanceof ApiError && linkedError.daily ? (
                  <div className="max-w-md p-2">
                    {/* The list beside it already says so on wide screens. */}
                    <QuotaNotice className={cn(failedEmpty && 'lg:hidden')} />
                    <Button className="ml-4 sm:ml-5" onClick={() => setJob(null)}>
                      <ArrowLeft />
                      {matches ? 'Back to For you' : 'Back to jobs'}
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
                        {matches ? 'Back to For you' : 'Back to jobs'}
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
        )}
      </div>
    </div>
  );
}
