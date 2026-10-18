import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams, useParams, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { Sparkles, UserRound, Search, AlertCircle, RefreshCw, Square, Clock, ArrowLeft, SearchX, Play } from 'lucide-react';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { excludedTerm, fromServerMatch, serverEvaluation, useEvaluations } from '../lib/evaluations';
import { IS_SELFHOSTED } from '../lib/mode';
import { usePins } from '../lib/foryou';
import { jobsParams, readSearchDefaults, excludeTerms, profilePlace, placeRank } from '../lib/jobQuery';
import { getStoredProfile } from '../lib/profileStorage';
import { useEvaluationRun, startRun, stopRun, clearRun, isRunning, BATCH } from '../lib/evaluationRun';
import type { Job, JobDetailResponse, JobsResponse } from '../lib/api';
import { fetcher, ApiError } from '../lib/api';
import { cachedFetcher } from '../lib/pageCache';
import { JobRow, JobRowSkeleton } from '../components/JobRow';
import { JobsToolbar } from '../components/JobsToolbar';
import { ReadingPane } from '../components/ReadingPane';
import { Button } from '../components/ui/button';
import { Popover } from '../components/ui/popover';
import { EmptyState } from '../components/ui/empty-state';
import { cn } from '../lib/utils';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { useAuth, useEntitlement } from '../context/AuthContext';
import { BYOK_ENABLED } from '../lib/saas/flags';
import { saas, type ServerMatch } from '../lib/saas/client';
import { AppliedButton } from '../components/AppliedButton';
import { useToast } from '../components/ui/toast';
import { post, runSync } from '../lib/selfhosted/client';

const PAGE_SIZE = 50;


/** Jobs (`all`) is the whole feed with the user's own filters. For you (`matches`) searches with the profile's defaults and can triage with AI. */
export function Home({ mode }: { mode: 'all' | 'matches' }) {
  const { id: pathId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const matches = mode === 'matches';
  const defaults = useMemo(() => readSearchDefaults(), []);
  const hasDefaults = Boolean(defaults.roles || defaults.keywords);
  // For you looks where the profile says the user works (cities, country, remote) and lists abroad last.
  const place = useMemo(() => profilePlace(getStoredProfile(), defaults), [defaults]);
  const evaluations = useEvaluations();
  const extension = useExtensionStatus();
  const run = useEvaluationRun();
  const { creditsLeft } = useEntitlement('ai_evaluate');
  const pins = usePins();
  const [isRetrying, setIsRetrying] = useState(false);
  const { session } = useAuth();

  // Signed in, For you lists what the server already scored against the account's profile (GET /v1/matches).
  // An empty list (free plan, nothing scored yet) or an error falls back to the in-browser search and evaluation below.
  const { data: serverData, error: serverError, setSize: setServerSize, isValidating: serverValidating } = useSWRInfinite<{ matches: ServerMatch[] }>(
    (_i, prev: { matches: ServerMatch[] } | null) => {
      if (!matches || !session || IS_SELFHOSTED) return null;
      if (prev && prev.matches.length < PAGE_SIZE) return null;
      return ['v1/matches', prev?.matches[prev.matches.length - 1]?.scored_at ?? ''];
    },
    ([, before]: [string, string]) => saas().listMatches({ limit: PAGE_SIZE, before: before || undefined }),
    { revalidateFirstPage: false, revalidateOnFocus: false, shouldRetryOnError: false }
  );
  const serverMatches = useMemo(() => serverData?.flatMap((p) => p.matches ?? []) ?? [], [serverData]);
  const fromServer = serverMatches.length > 0;
  const serverPending = matches && !IS_SELFHOSTED && Boolean(session) && !serverData && !serverError;
  const matchEvaluations = useMemo(() => Object.fromEntries(serverMatches.map((m) => [m.job.id, fromServerMatch(m)])), [serverMatches]);
  // Self-hosted scores ride along on the job row; hosted ones come from the server's matches or this browser.
  const evaluationOf = useCallback((job: Job) => (IS_SELFHOSTED ? serverEvaluation(job) : matchEvaluations[job.id] ?? evaluations[job.id]), [matchEvaluations, evaluations]);

  // Pinned postings that the search did not bring in are fetched by id.
  const [pinnedJobs, setPinnedJobs] = useState<Job[]>([]);
  useEffect(() => {
    if (!matches || pins.length === 0) {
      setPinnedJobs([]);
      return;
    }
    let alive = true;
    Promise.all(pins.map((id) => fetcher(`/v1/jobs/${id}`).then((d) => (d as JobDetailResponse).job).catch(() => null))).then((list) => {
      if (alive) setPinnedJobs(list.filter((j): j is Job => Boolean(j)));
    });
    return () => {
      alive = false;
    };
  }, [matches, pins]);
  // For you without search defaults has nothing to search for; only hand-picked postings show.
  const nothingToMatch = matches && !hasDefaults;

  const filters = {
    q: searchParams.get('q') || '',
    company: searchParams.get('company') || '',
    date: searchParams.get('date') || '',
    country: searchParams.get('country') || '',
    workplace: searchParams.get('workplace_type') || '',
  };
  const selectedJobId = pathId || searchParams.get('job') || '';
  const hasActiveFilters = Boolean(filters.q || filters.company || filters.date || filters.country || filters.workplace);
  // The local index has no location= and leaves country_code empty on many rows, so self-hosted only ranks by place.
  const baseParams = jobsParams(mode, filters, defaults, IS_SELFHOSTED ? undefined : place);
  const baseKey = baseParams.toString();

  const setJob = (id: string | null) => {
    // If we're using path routing, we navigate preserving search params (but deleting the legacy ?job=)
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('job'); // ensure clean URL
    const qs = nextParams.toString() ? '?' + nextParams.toString() : '';
    const basePath = mode === 'matches' ? '/matches' : '/jobs';
    
    if (id) {
      navigate(basePath + '/' + id + qs, { replace: true });
    } else {
      navigate(basePath + qs, { replace: true });
    }
  };

  // Each page starts where the last one ended, so this works whether the API serves 20 or 50 per page.
  const getKey = (_pageIndex: number, prev: JobsResponse | null) => {
    if (nothingToMatch || serverPending || fromServer) return null;
    if (prev && !prev.has_more) return null;
    const p = new URLSearchParams(baseKey);
    p.set('limit', String(PAGE_SIZE));
    p.set('offset', String(prev ? prev.offset + prev.limit : 0));
    return `/v1/jobs?${p.toString()}`;
  };

  const { data, size, setSize, error, mutate, isValidating } = useSWRInfinite<JobsResponse>(getKey, cachedFetcher as (url: string) => Promise<JobsResponse>, {
    revalidateFirstPage: false,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const handleRetry = async () => {
    setIsRetrying(true);
    try {
      setSize(1);
      await mutate(undefined, { revalidate: true });
    } finally {
      setIsRetrying(false);
    }
  };

  const rawJobs = useMemo(() => (data ? data.flatMap((page) => (page && Array.isArray(page.jobs) ? page.jobs : [])) : []), [data]);
  const excludes = useMemo(() => (matches ? excludeTerms(defaults) : []), [matches, defaults]);
  // Self-hosted: postings the backend's content filter excluded stay in the DB with the reason; hidden unless asked.
  const toast = useToast();
  const [showExcluded, setShowExcluded] = useState(false);
  const excludedCount = useMemo(() => (IS_SELFHOSTED ? rawJobs.filter((j) => excludedTerm(j) !== null).length : 0), [rawJobs]);

  const jobs = useMemo(() => {
    if (fromServer) return serverMatches.map((m) => m.job);
    const shown = excludedCount && !showExcluded ? rawJobs.filter((j) => excludedTerm(j) === null) : rawJobs;
    const list = excludes.length ? shown.filter((j) => !excludes.some((t) => j.title.toLowerCase().includes(t))) : shown;
    if (!matches) return list;
    // Hand-picked postings join the search results; evaluated postings float to the top by score, then the
    // user's own cities, then the rest of their country, abroad last.
    const seen = new Set(list.map((j) => j.id));
    const merged = [...pinnedJobs.filter((j) => !seen.has(j.id)), ...list];
    return merged.sort((a, b) => (evaluationOf(b)?.score ?? -1) - (evaluationOf(a)?.score ?? -1) || placeRank(b, place) - placeRank(a, place));
  }, [rawJobs, excludes, matches, evaluationOf, pinnedJobs, fromServer, serverMatches, place, excludedCount, showExcluded]);

  const total = fromServer ? undefined : data?.[0]?.total;
  const last = data?.[data.length - 1];
  const serverLast = serverData?.[serverData.length - 1];
  const isLoadingInitialData = serverPending || (!fromServer && !nothingToMatch && !data && !error);
  const isLoadingMore = isLoadingInitialData || (fromServer ? serverValidating : size > 0 && data !== undefined && typeof data[size - 1] === 'undefined');
  const isEmpty = !isLoadingInitialData && !error && jobs.length === 0;
  const isReachingEnd = isEmpty || (fromServer ? (serverLast?.matches.length ?? 0) < PAGE_SIZE : last?.has_more === false);
  const dailyLimit = error instanceof ApiError && error.daily;
  // The unfiltered feed stops at the API's shallow depth; say so instead of implying that is everything.
  const shallowEnd = isReachingEnd && !matches && !hasActiveFilters && rawJobs.length >= 20;

  // Infinite scroll: a sentinel well below the fold asks for the next page before the user reaches it.
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!root || !target || isReachingEnd || error) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !isLoadingMore && !isValidating) (fromServer ? setServerSize : setSize)((s) => s + 1);
      },
      { root, rootMargin: '0px 0px 1600px 0px' }
    );
    io.observe(target);
    return () => io.disconnect();
  }, [isReachingEnd, isLoadingMore, isValidating, error, setSize, rawJobs.length, fromServer, setServerSize, jobs.length]);

  // Desktop keeps a posting open at all times; phones open one only on tap. A deep link (/jobs/:id, ?job=) to a
  // posting outside the loaded list is fetched by id; the key matches ReadingPane's, so SWR asks only once.
  const listed = useMemo(() => (selectedJobId ? jobs.find((j) => j.id === selectedJobId) : undefined), [jobs, selectedJobId]);
  const { data: linkedData, error: linkedError } = useSWR<JobDetailResponse>(selectedJobId ? `/v1/jobs/${selectedJobId}` : null, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const selectedJob = selectedJobId ? listed || linkedData?.job || null : jobs[0] ?? null;
  const linkGone = !selectedJob && linkedError instanceof ApiError && (linkedError.status === 404 || linkedError.status === 400);
  const detailOpen = Boolean(selectedJobId);

  const scoredHere = useMemo(() => jobs.filter((j) => evaluationOf(j)).length, [jobs, evaluationOf]);
  // With a total (current API) the ceiling is exact; without one the runner pages until it finds enough.
  // Self-hosted scores the loaded postings on the backend, so only those count.
  const unscoredHere = useMemo(() => jobs.filter((j) => !evaluationOf(j) && excludedTerm(j) === null), [jobs, evaluationOf]);
  const available = IS_SELFHOSTED ? unscoredHere.length : Math.max(0, (total ?? (isReachingEnd ? jobs.length : 10_000)) - scoredHere);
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
  const requests = Math.ceil(chosen / BATCH);
  const begin = () => {
    setEvalOpen(false);
    if (IS_SELFHOSTED) {
      post<{ count: number }>('/api/jobs/bulk-evaluate', { ids: unscoredHere.slice(0, chosen).map((j) => Number(j.id)) })
        .then((r) => {
          toast(`Scoring ${r.count.toLocaleString()} ${r.count === 1 ? 'posting' : 'postings'} with your AI in the background. Scores appear here as they finish.`, 'success');
          // ponytail: one refresh after a minute; poll the task WebSocket if runs routinely take longer.
          setTimeout(() => void mutate(), 60_000);
        })
        .catch((e) => toast(e instanceof Error ? e.message : String(e), 'error'));
      return;
    }
    clearRun();
    startRun(baseParams, chosen, pinnedJobs, excludes);
  };

  const excludedToggle = excludedCount > 0 && (
    <label className="ml-2 inline-flex cursor-pointer items-center gap-1.5 first:ml-0">
      <input type="checkbox" checked={showExcluded} onChange={(e) => setShowExcluded(e.target.checked)} className="size-3.5 accent-primary" />
      Show {excludedCount.toLocaleString()} excluded by your filters
    </label>
  );

  const firstSync = async () => {
    try {
      await runSync();
      toast('Sync started. New postings appear here as companies finish.', 'success');
      navigate('/settings/activity');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const summary = isLoadingInitialData
    ? 'Loading'
    : dailyLimit
    ? 'Daily limit reached'
    : error
    ? 'Feed unavailable'
    : total !== undefined
    ? `${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'}`
    : !matches && !hasActiveFilters
    ? `Latest from ${jobs.length.toLocaleString()}${isReachingEnd ? "" : "+"} employers`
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
      ) : (
        <>
          <UpgradeGate feature="ai_evaluate" size="sm">
          <Button
            ref={evalBtnRef}
            size="sm"
            variant="primary"
            disabled={(!IS_SELFHOSTED && !extension) || available === 0}
            aria-haspopup="dialog"
            aria-expanded={evalOpen}
            onClick={() => setEvalOpen((o) => !o)}
            title={extension || IS_SELFHOSTED ? undefined : BYOK_ENABLED ? 'Connect the extension to evaluate with your AI key' : 'Connect the extension to evaluate with AI'}
          >
            <Sparkles />
            {available === 0 ? 'All evaluated' : 'Evaluate with AI'}
          </Button>
          </UpgradeGate>
          <Popover open={evalOpen} onClose={() => setEvalOpen(false)} anchorRef={evalBtnRef} align="end" className="w-80 p-4">
            <div role="dialog" aria-label="Evaluate postings with AI">
              <p className="text-sm font-medium text-foreground">How many postings?</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {IS_SELFHOSTED
                  ? `${available.toLocaleString()} of the postings listed here ${available === 1 ? 'is' : 'are'} not scored yet.`
                  : total !== undefined ? `${available.toLocaleString()} of ${total.toLocaleString()} matches are not scored yet.` : 'Unscored postings from this search, newest first.'}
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
                {chosen > 0 && IS_SELFHOSTED
                  ? `${chosen.toLocaleString()} ${chosen === 1 ? 'posting goes' : 'postings go'} to the AI provider in Settings, highest in the list first. No credits; scores land on each posting as the backend finishes.`
                  : chosen > 0 && !BYOK_ENABLED
                  ? `${chosen.toLocaleString()} ${chosen === 1 ? 'posting costs 1 AI credit' : `postings cost up to ${chosen.toLocaleString()} AI credits`}, one per posting scored. You have ${creditsLeft.toLocaleString()} left${chosen > creditsLeft ? ', so the run stops when they run out' : ''}. Postings the AI cannot score are free. You can stop any time.`
                  : chosen > 0
                  ? `${requests.toLocaleString()} ${requests === 1 ? 'request' : 'requests'} to your own AI key, ${BATCH} postings each. Scores save as they arrive; you can stop any time.`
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
    <main className="flex-1 min-h-0 flex flex-col">
      <div className="mx-auto flex w-full max-w-[1360px] flex-1 min-h-0 flex-col gap-4 px-4 pt-5 pb-16 sm:px-8 md:pb-6">
        <div className={cn(detailOpen && 'hidden lg:block')}>
          <JobsToolbar
            compact={matches}
            resultSummary={summary}
            action={evaluateControl || null}
            note={
              matches ? (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {fromServer ? 'Scored by your account against your profile' : `${defaults.roles ? 'Matching your target roles' : 'Matching your keywords'}${place.cities.length ? ` in ${place.cities.slice(0, 3).join(', ')} first` : place.country === 'IN' ? ' in India' : ''} and postings you pin from Jobs`} (
                  <Link to="/profile#search-defaults" className="text-primary-text underline-offset-2 hover:underline">edit</Link>).
                  {runStatus && <span className={cn('ml-2', run.failure ? 'text-destructive' : 'text-foreground')}>{runStatus}</span>}
                  {excludedToggle}
                </p>
              ) : excludedCount > 0 ? (
                <p className="mt-1.5 text-xs text-muted-foreground">{excludedToggle}</p>
              ) : null
            }
          />
        </div>

        {nothingToMatch && pinnedJobs.length === 0 && !fromServer && !serverPending ? (
          <EmptyState
            icon={<UserRound />}
            title="Batch evaluate matches with AI"
            body="Set up your search defaults to automatically find matching jobs. Connect the extension to batch evaluate and score all of them at once with AI."
            action={
              <>
                <Button asChild variant="primary">
                  <Link to="/profile#search-defaults">Set search defaults</Link>
                </Button>
                <Button asChild variant="secondary">
                  <Link to="/jobs">Browse jobs</Link>
                </Button>
              </>
            }
          />
        ) : (
          <div className="flex flex-1 min-h-0 gap-4">
            {/* List */}
            <section aria-label="Job postings" className={cn('min-h-0 w-full flex-col lg:flex lg:w-[420px] xl:w-[460px] lg:shrink-0', detailOpen ? 'hidden' : 'flex')}>
              <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-card">
                {isLoadingInitialData && (
                  <ul aria-busy="true" aria-label="Loading postings">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <JobRowSkeleton key={i} />
                    ))}
                  </ul>
                )}

                {dailyLimit && (
                  <EmptyState
                    icon={<Clock />}
                    title="Daily browsing limit reached"
                    body={error.message}
                  />
                )}

                {error && !dailyLimit && (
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

                {isEmpty && IS_SELFHOSTED && !hasActiveFilters && !matches && rawJobs.length === 0 ? (
                  <EmptyState
                    icon={<Search />}
                    title="No jobs yet"
                    body="Run a sync to read the career sites of the companies you picked. The first one takes a few minutes."
                    action={
                      <>
                        <Button variant="primary" onClick={firstSync}>
                          <Play />
                          Run a sync
                        </Button>
                        <Button asChild>
                          <Link to="/portals">Choose companies</Link>
                        </Button>
                      </>
                    }
                  />
                ) : isEmpty && (
                  <EmptyState
                    icon={<Search />}
                    title="No postings match"
                    body={
                      excludedCount > 0 && !showExcluded
                        ? `All ${excludedCount.toLocaleString()} postings here were excluded by your filters.`
                        : hasActiveFilters ? 'Remove a keyword or widen the filters.' : matches ? 'Nothing matches your search defaults yet. Widen them in your profile.' : 'The feed is empty right now. Check back soon.'
                    }
                    action={
                      excludedCount > 0 && !showExcluded ? <Button onClick={() => setShowExcluded(true)}>Show excluded</Button> : hasActiveFilters && <Button onClick={() => setSearchParams(new URLSearchParams())}>Clear filters</Button>
                    }
                  />
                )}

                {jobs.length > 0 && (
                  <ul>
                    {jobs.map((job) => (
                      <JobRow key={job.id} evaluation={evaluationOf(job)} job={job} selected={selectedJob?.id === job.id} onSelect={(j) => setJob(j.id)} action={matches ? <AppliedButton job={job} size="sm" /> : undefined} />
                    ))}
                    {!isReachingEnd && Array.from({ length: 3 }).map((_, i) => <JobRowSkeleton key={`tail${i}`} />)}
                  </ul>
                )}
                <div ref={sentinelRef} aria-hidden="true" className="h-px" />

                {jobs.length > 0 && isReachingEnd && !isEmpty && (
                  <p className="p-3 text-center text-sm text-muted-foreground">
                    {shallowEnd ? 'That is the latest from every employer. Search or filter to see all of their postings.' : 'End of results'}
                  </p>
                )}
              </div>
            </section>

            {/* Reading pane */}
            {selectedJob ? (
              <section aria-label="Job details" className={cn('min-h-0 min-w-0 flex-1', detailOpen ? 'block' : 'hidden lg:block')}>
                <ReadingPane forYou={matches} evaluation={evaluationOf(selectedJob)} job={selectedJob} onBack={() => setJob(null)} />
              </section>
            ) : selectedJobId ? (
              <section aria-label="Job details" className="min-h-0 min-w-0 flex-1 rounded-md border border-border bg-card">
                {linkGone || linkedError ? (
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
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}
