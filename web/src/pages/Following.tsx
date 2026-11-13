import { useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { Trash2, Pencil, ArrowRight, Building2, Search } from 'lucide-react';
import { Page, PageHeader, Section } from '../components/ui/page';
import { EmptyState } from '../components/ui/empty-state';
import { IconButton } from '../components/ui/icon-button';
import { Chip } from '../components/ui/chip';
import { CompanyLogo } from '../components/CompanyLogo';
import { FollowButton } from '../components/FollowButton';
import { useToast } from '../components/ui/toast';
import { fetcher, type CompaniesResponse, type JobsResponse } from '../lib/api';
import { countText } from '../lib/jobQuery';
import { ApiError, saas, type Follow, type SearchAlert } from '../lib/saas/client';
import { useFollows, useSearchAlerts } from '../lib/saas/hooks';
import { LIMIT_MESSAGES, newBadgeText, pushLocked, pushNotice, type AlertState } from '../lib/alerts';
import { paramsFromSaved } from '../lib/savedSearch';
import { appliedFilters } from '../lib/appliedFilters';
import { locationSummary } from '../lib/jobFacts';
import { formatRelativeTime } from '../lib/utils';

function NewBadge({ row }: { row: AlertState }) {
  const text = newBadgeText(row);
  return text ? (
    <span className="shrink-0 rounded-full bg-tint-blue px-2 py-0.5 text-xs font-medium text-foreground">
      {text}
    </span>
  ) : null;
}

function PushSwitch({ row, label, onChange }: { row: AlertState; label: string; onChange: (push: boolean) => void }) {
  const notice = pushNotice(row);
  return (
    <div className="flex flex-col items-end gap-0.5 text-right">
      <label className="flex items-center gap-2 text-xs sm:text-sm text-muted-foreground cursor-pointer select-none">
        <span>Instant alerts</span>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          checked={row.push && !pushLocked(row)}
          disabled={pushLocked(row)}
          onChange={(e) => onChange(e.target.checked)}
          className="size-4 accent-primary cursor-pointer rounded-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
        />
      </label>
      {notice && (
        <Link
          to={notice.to}
          className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
        >
          {notice.text}
        </Link>
      )}
    </div>
  );
}

function FollowedCompanyCard({
  follow,
  onOpenCompany,
  onTogglePush,
  onUnfollow,
}: {
  follow: Follow;
  onOpenCompany: (id: string, company: string) => void;
  onTogglePush: (push: boolean) => void;
  onUnfollow: () => void;
}) {
  const companyJobsUrl = useMemo(
    () => `/v1/jobs?company=${encodeURIComponent(follow.company)}&limit=3&sort=recent`,
    [follow.company]
  );
  const { data: jobsData, isLoading: jobsLoading } = useSWR<JobsResponse>(
    follow.company ? companyJobsUrl : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false, dedupingInterval: 600_000, revalidateIfStale: false }
  );

  const openCount = jobsData?.total != null
    ? countText(jobsData.total, jobsData.total_capped)
    : (jobsData?.jobs ? `${jobsData.jobs.length}` : null);
  const openLabel = openCount != null
    ? `${openCount} open ${jobsData?.total === 1 ? 'job' : 'jobs'}`
    : (jobsLoading ? 'Checking jobs...' : null);

  const handleJobClick = () => {
    void saas().markFollowSeen(follow.id).catch(() => {});
  };

  return (
    <div className="rounded-md border border-border bg-card p-4 sm:p-5 flex flex-col justify-between gap-3 min-w-0 overflow-hidden shadow-2xs">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <CompanyLogo name={follow.company} size={36} className="shrink-0 rounded-xs border border-border" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => onOpenCompany(follow.id, follow.company)}
                className="text-left font-medium text-sm sm:text-base text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground truncate cursor-pointer max-w-full"
              >
                {follow.company}
              </button>
              <NewBadge row={follow} />
            </div>
            {openLabel && (
              <p className="text-xs text-muted-foreground truncate">{openLabel}</p>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-border/40">
          <PushSwitch
            row={follow}
            label={`Instant alerts for ${follow.company}`}
            onChange={onTogglePush}
          />
          <IconButton
            label={`Unfollow ${follow.company}`}
            onClick={onUnfollow}
            className="focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
          >
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      </div>

      <div className="border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Newest roles</span>
          <Link
            to={`/jobs?${new URLSearchParams({ company: follow.company })}`}
            onClick={() => onOpenCompany(follow.id, follow.company)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
          >
            See jobs
            <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        </div>

        {jobsLoading && !jobsData && (
          <div className="space-y-2 py-1">
            <div className="h-4 w-3/4 rounded bg-muted animate-pulse" />
            <div className="h-4 w-1/2 rounded bg-muted animate-pulse" />
          </div>
        )}

        {jobsData && jobsData.jobs.length === 0 && (
          <p className="text-xs text-muted-foreground py-1">No active roles found right now.</p>
        )}

        {jobsData && jobsData.jobs.length > 0 && (
          <ul className="divide-y divide-border/40">
            {jobsData.jobs.slice(0, 3).map((job) => {
              const loc = locationSummary(job) ?? job.location;
              const age = formatRelativeTime(job.posted_at || job.created_at);
              return (
                <li key={job.id} className="py-2 first:pt-0 last:pb-0 min-w-0">
                  <Link
                    to={`/jobs/${job.id}`}
                    onClick={handleJobClick}
                    className="group flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground rounded-xs"
                  >
                    <span className="font-medium text-foreground group-hover:text-primary-text group-hover:underline truncate min-w-0 sm:max-w-[70%]">
                      {job.title}
                    </span>
                    <span className="shrink-0 text-muted-foreground text-[11px] sm:text-xs">
                      {[loc, age].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="border-t border-border/60 pt-2 flex items-center justify-between text-xs">
        <Link
          to={`/jobs?${new URLSearchParams({ company: follow.company })}`}
          onClick={() => onOpenCompany(follow.id, follow.company)}
          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
        >
          See {follow.company} jobs
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

function SavedSearchCard({
  alert,
  isRenaming,
  onStartRename,
  onFinishRename,
  onCancelRename,
  onOpenAlert,
  onTogglePush,
  onDelete,
}: {
  alert: SearchAlert;
  isRenaming: boolean;
  onStartRename: () => void;
  onFinishRename: (name: string) => void;
  onCancelRename: () => void;
  onOpenAlert: (id: string, params: Record<string, string>) => void;
  onTogglePush: (push: boolean) => void;
  onDelete: () => void;
}) {
  const name = alert.name || alert.params.q || alert.params.nl || 'Search alert';
  const sp = useMemo(() => paramsFromSaved(alert.params), [alert.params]);
  const chips = useMemo(() => appliedFilters(sp), [sp]);
  const q = sp.get('q');
  const allChips = useMemo(() => {
    const list: { id: string; label: string }[] = [];
    if (q && q !== alert.name) {
      list.push({ id: 'q', label: `“${q}”` });
    }
    for (const c of chips) {
      list.push({ id: c.id, label: c.label });
    }
    return list;
  }, [q, alert.name, chips]);

  const previewUrl = useMemo(() => {
    const p = new URLSearchParams(paramsFromSaved(alert.params));
    p.set('limit', '3');
    p.set('sort', 'recent');
    return `/v1/jobs?${p.toString()}`;
  }, [alert.params]);

  const { data: previewData, isLoading: previewLoading } = useSWR<JobsResponse>(
    previewUrl,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false, dedupingInterval: 600_000, revalidateIfStale: false }
  );

  const handleJobClick = () => {
    void saas().markSearchAlertSeen(alert.id).catch(() => {});
  };

  return (
    <div className="rounded-md border border-border bg-card p-4 sm:p-5 flex flex-col justify-between gap-3 min-w-0 overflow-hidden shadow-2xs">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {isRenaming ? (
            <input
              autoFocus
              aria-label="Alert name"
              maxLength={80}
              defaultValue={alert.name ?? ''}
              onBlur={(e) => onFinishRename(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') onCancelRename();
              }}
              className="h-8 min-w-0 flex-1 rounded-xs border border-border bg-transparent px-2 text-sm outline-none focus:border-foreground"
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => onOpenAlert(alert.id, alert.params)}
                className="text-left font-medium text-sm sm:text-base text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground truncate cursor-pointer max-w-full"
              >
                {name}
              </button>
              <NewBadge row={alert} />
            </div>
          )}
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-border/40">
          <PushSwitch
            row={alert}
            label={`Instant alerts for ${name}`}
            onChange={onTogglePush}
          />
          <IconButton
            label={`Rename ${name}`}
            onClick={onStartRename}
            className="focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
          >
            <Pencil className="size-4" />
          </IconButton>
          <IconButton
            label={`Delete alert ${name}`}
            onClick={onDelete}
            className="focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
          >
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 py-0.5">
        {allChips.map((c) => (
          <Chip key={c.id} size="sm" tone="neutral" className="text-xs">
            {c.label}
          </Chip>
        ))}
        {allChips.length === 0 && (
          <span className="text-xs text-muted-foreground">All jobs (no filters)</span>
        )}
      </div>

      <div className="border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Newest matches</span>
          {previewData?.total != null && (
            <span className="text-xs text-muted-foreground">
              {countText(previewData.total, previewData.total_capped)} total
            </span>
          )}
        </div>

        {previewLoading && !previewData && (
          <div className="space-y-2 py-1">
            <div className="h-4 w-3/4 rounded bg-muted animate-pulse" />
            <div className="h-4 w-1/2 rounded bg-muted animate-pulse" />
          </div>
        )}

        {previewData && previewData.jobs.length === 0 && (
          <p className="text-xs text-muted-foreground py-1">No active matches found right now.</p>
        )}

        {previewData && previewData.jobs.length > 0 && (
          <ul className="divide-y divide-border/40">
            {previewData.jobs.slice(0, 3).map((job) => {
              const loc = locationSummary(job) ?? job.location;
              const age = formatRelativeTime(job.posted_at || job.created_at);
              return (
                <li key={job.id} className="py-2 first:pt-0 last:pb-0 min-w-0">
                  <Link
                    to={`/jobs/${job.id}`}
                    onClick={handleJobClick}
                    className="group flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground rounded-xs"
                  >
                    <div className="min-w-0 sm:max-w-[70%] truncate">
                      <span className="font-medium text-foreground group-hover:text-primary-text group-hover:underline">
                        {job.title}
                      </span>
                      <span className="text-muted-foreground ml-1.5">
                        at {job.company}
                      </span>
                    </div>
                    <span className="shrink-0 text-muted-foreground text-[11px] sm:text-xs">
                      {[loc, age].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="border-t border-border/60 pt-2 flex items-center justify-between text-xs">
        <button
          type="button"
          onClick={() => onOpenAlert(alert.id, alert.params)}
          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground cursor-pointer"
        >
          View search results
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const SUGGESTED_COMPANIES_FALLBACK = [
  { name: 'Google', job_count: 0 },
  { name: 'Microsoft', job_count: 0 },
  { name: 'Amazon', job_count: 0 },
  { name: 'Stripe', job_count: 0 },
  { name: 'Datadog', job_count: 0 },
  { name: 'Meta', job_count: 0 },
];

function SuggestedCompaniesEmptyState({
  followedCompanies,
}: {
  followedCompanies: string[];
}) {
  const { data: topData } = useSWR<CompaniesResponse>(
    '/v1/companies?limit=12',
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const followedSet = useMemo(
    () => new Set(followedCompanies.map((c) => c.toLowerCase())),
    [followedCompanies]
  );

  const suggested = useMemo(() => {
    const list = topData?.companies?.filter((c) => !followedSet.has(c.name.toLowerCase())) ?? [];
    if (list.length >= 5) return list.slice(0, 6);
    const fallback = SUGGESTED_COMPANIES_FALLBACK.filter((c) => !followedSet.has(c.name.toLowerCase()));
    return [...list, ...fallback].slice(0, 6);
  }, [topData, followedSet]);

  return (
    <div className="rounded-md border border-border bg-card p-6 flex flex-col items-center text-center">
      <div className="mb-3 text-muted-foreground">
        <Building2 className="size-6" aria-hidden="true" />
      </div>
      <h3 className="text-base font-semibold text-foreground">No companies followed yet</h3>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        Follow companies to get notified when they post new roles and track all their open jobs in one place.
      </p>
      <div className="mt-3">
        <Link
          to="/jobs"
          className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
        >
          Browse all jobs
        </Link>
      </div>

      <div className="mt-6 w-full border-t border-border pt-6 text-left">
        <h4 className="text-xs font-medium uppercase tracking-wider text-muted-foreground mb-3">
          Suggested companies to follow
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {suggested.map((c) => (
            <div
              key={c.name}
              className="flex items-center justify-between gap-2.5 p-3 rounded-xs border border-border bg-card hover:bg-muted/30 transition-colors min-w-0"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <CompanyLogo name={c.name} size={32} className="shrink-0 rounded-xs border border-border" />
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/jobs?${new URLSearchParams({ company: c.name })}`}
                    className="block font-medium text-sm text-foreground hover:underline truncate focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
                  >
                    {c.name}
                  </Link>
                  <span className="block text-xs text-muted-foreground truncate">
                    {c.job_count ? `${c.job_count.toLocaleString()} open jobs` : 'View jobs'}
                  </span>
                </div>
              </div>
              <FollowButton company={c.name} size="sm" variant="button" className="shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Following() {
  const toast = useToast();
  const navigate = useNavigate();
  const follows = useFollows();
  const alerts = useSearchAlerts();
  const [renaming, setRenaming] = useState<string | null>(null);
  const fail = (what: string, isAlert = false) => (e: unknown) =>
    toast(
      e instanceof ApiError && e.code === 'limit_reached'
        ? (isAlert ? LIMIT_MESSAGES.alert : LIMIT_MESSAGES.follow)
        : `Could not ${what}.`,
      'error'
    );

  const openCompany = (id: string, company: string) => {
    void saas().markFollowSeen(id).then(() => follows.mutate()).catch(() => {});
    navigate(`/jobs?${new URLSearchParams({ company })}`);
  };

  const openAlert = (id: string, params: Record<string, string>) => {
    void saas().markSearchAlertSeen(id).then(() => alerts.mutate()).catch(() => {});
    navigate(`/jobs?${paramsFromSaved(params)}`);
  };

  const rename = async (id: string, name: string) => {
    setRenaming(null);
    await saas()
      .updateSearchAlert(id, { name: name.trim() || null })
      .then(() => alerts.mutate())
      .catch(fail('rename the alert', true));
  };

  const followedCompanyNames = useMemo(
    () => follows.data?.follows.map((f) => f.company) ?? [],
    [follows.data?.follows]
  );

  return (
    <Page>
      <PageHeader
        title="Following"
        description="Companies you follow and searches you want alerts for. New jobs show here on every plan; instant Telegram messages are part of Pro."
      />

      <Section title={`Companies${follows.data ? ` (${follows.data.follows.length} of ${follows.data.max})` : ''}`}>
        {follows.data && follows.data.follows.length === 0 && (
          <SuggestedCompaniesEmptyState followedCompanies={followedCompanyNames} />
        )}
        {follows.data && follows.data.follows.length > 0 && (
          <div className="grid grid-cols-1 gap-4">
            {follows.data.follows.map((f) => (
              <FollowedCompanyCard
                key={f.id}
                follow={f}
                onOpenCompany={openCompany}
                onTogglePush={(push) =>
                  void saas()
                    .followCompany(f.company, push)
                    .then(() => follows.mutate())
                    .catch(fail('change alerts'))
                }
                onUnfollow={() =>
                  void saas()
                    .unfollow(f.id)
                    .then(() => follows.mutate())
                    .catch(fail('unfollow'))
                }
              />
            ))}
          </div>
        )}
      </Section>

      <Section title={`Search alerts${alerts.data ? ` (${alerts.data.alerts.length} of ${alerts.data.max})` : ''}`}>
        {alerts.data && alerts.data.alerts.length === 0 && (
          <EmptyState
            compact
            icon={<Search className="size-6 text-muted-foreground" aria-hidden="true" />}
            title="No search alerts yet"
            body="Set filters on the Jobs page, open Filters and press Alert me to get notified of new matches."
            action={
              <Link
                to="/jobs"
                className="text-xs font-medium text-foreground underline underline-offset-4 hover:text-primary-text focus-visible:outline-2 focus-visible:outline-foreground"
              >
                Go to jobs
              </Link>
            }
          />
        )}
        {alerts.data && alerts.data.alerts.length > 0 && (
          <div className="grid grid-cols-1 gap-4">
            {alerts.data.alerts.map((a) => (
              <SavedSearchCard
                key={a.id}
                alert={a}
                isRenaming={renaming === a.id}
                onStartRename={() => setRenaming(a.id)}
                onFinishRename={(name) => void rename(a.id, name)}
                onCancelRename={() => setRenaming(null)}
                onOpenAlert={openAlert}
                onTogglePush={(push) =>
                  void saas()
                    .updateSearchAlert(a.id, { push })
                    .then(() => alerts.mutate())
                    .catch(fail('change alerts', true))
                }
                onDelete={() =>
                  void saas()
                    .deleteSearchAlert(a.id)
                    .then(() => alerts.mutate())
                    .catch(fail('delete the alert', true))
                }
              />
            ))}
          </div>
        )}
      </Section>
    </Page>
  );
}
