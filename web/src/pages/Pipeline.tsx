import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useSearchParams } from 'react-router-dom';
import { Plus, ExternalLink, Trash2, Mail, Copy, Check, Search, CalendarClock, KanbanSquare, Archive, ArchiveRestore, Upload, Download, ChevronDown, MessageSquareReply, Pencil } from 'lucide-react';
import { Button } from '../components/ui/button';
import { IconButton } from '../components/ui/icon-button';
import { Dialog } from '../components/ui/dialog';
import { confirmDialog } from '../components/ui/confirm';
import { Popover } from '../components/ui/popover';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { ExtensionCounter } from '../components/ExtensionCounter';
import { EmptyState } from '../components/ui/empty-state';
import { SegmentedControl } from '../components/ui/segmented';
import { StatusBadge, StatusDot } from '../components/ui/status-badge';
import { CompanyLogo } from '../components/CompanyLogo';
import { StatusMenu } from '../components/ui/status-menu';
import { Chip } from '../components/ui/chip';
import { useToast } from '../components/ui/toast';
import { Page, PageHeader } from '../components/ui/page';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useEvaluations } from '../lib/evaluations';
import { applicationsToCsv } from '../lib/trackerIo';
import { TrackerImportDialog } from '../components/TrackerImportDialog';
import { groupFollowUps, nudgeEmail, daysUntilFollowUp, followUpTarget, notifyDueFollowUps } from '../lib/followups';
import { downloadFollowUpIcs } from '../lib/ics';
import {
  updateApplicationStatus,
  updateApplicationFollowUp,
  snoozeApplicationFollowUp,
  setApplicationFollowUpDate,
  deleteTrackedApplication,
  addTrackedApplication,
  logApplicationReply,
  updateApplicationReply,
  deleteApplicationReply,
  getStoredProfile,
  useSyncState,
} from '../lib/profileStorage';
import { REPLY_TYPES, replyLabel, latestReply, sortRepliesNewestFirst, replyChipTone } from '../lib/replies';
import { STATUS_ORDER, STATUS_CONFIG, type TrackedApplication, type ApplicationStatus, type ReplyType, type ReplyEntry } from '../types/tracker';
import { cn, safeHttpUrl } from '../lib/utils';
import { HOSTED } from '../lib/mode';

type Tab = 'board' | 'followups' | 'stats';

/** The board shows these four; Archived lives behind the header button. */
const BOARD_STAGES = STATUS_ORDER.filter((s) => s !== 'ARCHIVED');
const DRAG_TYPE = 'application/x-careeragent-job';

/** One pass over the list instead of a filter per stage. */
const groupByStatus = (list: TrackedApplication[]) => {
  const g = {} as Record<ApplicationStatus, TrackedApplication[]>;
  for (const s of STATUS_ORDER) g[s] = [];
  for (const a of list) (g[a.status] ??= []).push(a);
  return g;
};

/** Saved / saving / failed, announced politely; silent when everything is saved. */
function SyncIndicator({ state }: { state: 'saved' | 'saving' | 'failed' }) {
  return (
    <span role="status" aria-live="polite" className={cn('text-xs', state === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
      {state === 'saving' ? 'Saving…' : state === 'failed' ? 'Not saved yet, will retry' : ''}
    </span>
  );
}

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function Pipeline({ tab }: { tab: Tab }) {
  const [apps] = useStoredApplications();
  const syncState = useSyncState();
  const byStatus = useMemo(() => groupByStatus(apps), [apps]);
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get('q') || '';
  const evaluations = useEvaluations();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);
  const exportAnchorRef = useRef<HTMLButtonElement>(null);
  const [nudgeApp, setNudgeApp] = useState<TrackedApplication | null>(null);
  const [detailsAppId, setDetailsAppId] = useState<string | null>(null);
  const [focusReplyForm, setFocusReplyForm] = useState(false);
  const [deleteApp, setDeleteApp] = useState<TrackedApplication | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [layout, setLayout] = useState<'board' | 'list'>('board');
  const toast = useToast();

  const detailsApp = useMemo(
    () => (detailsAppId ? apps.find((a) => a.id === detailsAppId) ?? null : null),
    [apps, detailsAppId]
  );

  const openReply = (a: TrackedApplication) => {
    setDetailsAppId(a.id);
    setFocusReplyForm(true);
  };
  const openDetails = (a: TrackedApplication) => {
    setDetailsAppId(a.id);
    setFocusReplyForm(false);
  };

  const downloadFile = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    setExportOpen(false);
    try {
      const csv = applicationsToCsv(apps, evaluations);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const today = new Date().toISOString().slice(0, 10);
      downloadFile(blob, `careeragent-pipeline-${today}.csv`);
      toast('Exported pipeline as CSV', 'success');
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const exportXlsx = async () => {
    setExportOpen(false);
    setIsExportingXlsx(true);
    try {
      const { exportApplicationsToXlsx } = await import('../lib/xlsx');
      const blob = await exportApplicationsToXlsx(apps, evaluations);
      const today = new Date().toISOString().slice(0, 10);
      downloadFile(blob, `careeragent-pipeline-${today}.xlsx`);
      toast('Exported pipeline as Excel (.xlsx)', 'success');
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setIsExportingXlsx(false);
    }
  };

  const exportJson = () => {
    setExportOpen(false);
    try {
      const json = JSON.stringify(apps, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const today = new Date().toISOString().slice(0, 10);
      downloadFile(blob, `careeragent-pipeline-${today}.json`);
      toast('Exported pipeline as JSON', 'success');
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const groups = useMemo(() => groupFollowUps(apps), [apps]);
  // Only when permission is already granted; never prompts.
  useEffect(() => { notifyDueFollowUps(apps); }, [apps]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter((a) => a.company.toLowerCase().includes(q) || a.title.toLowerCase().includes(q) || (a.location || '').toLowerCase().includes(q));
  }, [apps, query]);

  const setStatus = (id: string, status: ApplicationStatus) => {
    try {
      updateApplicationStatus(id, status);
      toast(`Moved to ${STATUS_CONFIG[status].label}`);
    } catch (e) {
      toast(`Could not move the job: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };
  const confirmDelete = () => {
    if (!deleteApp) return;
    deleteTrackedApplication(deleteApp.id);
    setDeleteApp(null);
    toast('Removed from pipeline');
  };

  const tabs = (
    <nav aria-label="Pipeline sections" className="flex items-center gap-1 border-b border-border -mb-px">
      {[
        { to: '/pipeline', label: 'Board', count: apps.length },
        { to: '/pipeline/followups', label: 'Follow-ups', count: groups.actionable },
        { to: '/pipeline/stats', label: 'Stats' },
      ].map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end
          className={({ isActive }) =>
            cn(
              'relative hit inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-base font-medium transition-colors',
              isActive ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
            )
          }
        >
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className="text-sm tabular-nums text-muted-foreground">{t.count}</span>}
        </NavLink>
      ))}
    </nav>
  );

  return (
    <Page width="full" className="flex min-h-full flex-col" footer={false}>
      <PageHeader
        title="Pipeline"
        description="Every job you saved or applied to, with follow-ups timed three days after you apply."
        actions={
          <>
            <SyncIndicator state={syncState} />
            {tab === 'board' && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  type="search"
                  aria-label="Filter pipeline by company, title or location"
                  placeholder="Filter"
                  value={query}
                  onChange={(e) => {
                    const next = new URLSearchParams(searchParams);
                    if (e.target.value.trim()) next.set('q', e.target.value);
                    else next.delete('q');
                    setSearchParams(next, { replace: true });
                  }}
                  className="w-44 pl-8 sm:w-56"
                />
              </div>
            )}
            {tab === 'board' && (
              <div className="hidden lg:inline-flex">
                <SegmentedControl<'board' | 'list'>
                  ariaLabel="Pipeline layout"
                  value={layout}
                  onChange={setLayout}
                  options={[
                    { value: 'board', label: 'Board' },
                    { value: 'list', label: 'List' },
                  ]}
                />
              </div>
            )}
            {tab === 'board' && (
              <Button onClick={() => setArchiveOpen(true)}>
                <Archive />
                Archived ({byStatus.ARCHIVED.length})
              </Button>
            )}
            <Button onClick={() => setIsImportOpen(true)}>
              <Upload />
              Import
            </Button>
            <div className="relative inline-block">
              <Button ref={exportAnchorRef} onClick={() => setExportOpen((o) => !o)} disabled={isExportingXlsx}>
                <Download />
                Export
                <ChevronDown className="size-3.5 text-muted-foreground" />
              </Button>
              <Popover open={exportOpen} onClose={() => setExportOpen(false)} anchorRef={exportAnchorRef} align="end" className="w-40 p-1">
                <ul role="menu" aria-label="Export options">
                  <li role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={exportCsv}
                      className="flex w-full items-center px-3 py-2 text-left text-sm font-normal text-foreground hover:bg-muted rounded-xs cursor-pointer"
                    >
                      CSV
                    </button>
                  </li>
                  <li role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={exportXlsx}
                      className="flex w-full items-center px-3 py-2 text-left text-sm font-normal text-foreground hover:bg-muted rounded-xs cursor-pointer"
                    >
                      Excel (.xlsx)
                    </button>
                  </li>
                  <li role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={exportJson}
                      className="flex w-full items-center px-3 py-2 text-left text-sm font-normal text-foreground hover:bg-muted rounded-xs cursor-pointer"
                    >
                      JSON
                    </button>
                  </li>
                </ul>
              </Popover>
            </div>
            <Button variant="primary" onClick={() => setIsAddOpen(true)}>
              <Plus />
              Add job
            </Button>
          </>
        }
        tabs={tabs}
      />
      {HOSTED && <ExtensionCounter />}

      {tab === 'board' && (
        <Board
          apps={filtered}
          total={apps.length}
          query={query}
          layout={layout}
          onStatus={setStatus}
          onNudge={setNudgeApp}
          onReply={openReply}
          onDetails={openDetails}
          onDelete={setDeleteApp}
          onAdd={() => setIsAddOpen(true)}
          onImport={() => setIsImportOpen(true)}
        />
      )}
      {tab === 'followups' && <FollowUps apps={apps} onNudge={setNudgeApp} />}
      {tab === 'stats' && <Stats apps={apps} />}

      <Dialog open={archiveOpen} onClose={() => setArchiveOpen(false)} title="Archived jobs" description="Restore a job to put it back on the board under Saved.">
        {byStatus.ARCHIVED.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is archived.</p>
        ) : (
          <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
            {byStatus.ARCHIVED.map((a) => (
              <li key={a.id} className="flex items-center gap-3 rounded-md border border-border bg-card p-3">
                <CompanyLogo name={a.company} size={28} className="shrink-0 rounded-xs" />
                <button
                  type="button"
                  onClick={() => openDetails(a)}
                  className="min-w-0 flex-1 text-left cursor-pointer hover:underline text-sm"
                >
                  <span className="block truncate font-medium text-foreground">{a.title}</span>
                  <span className="block truncate text-muted-foreground">{a.company}</span>
                </button>
                <Button size="sm" onClick={() => setStatus(a.id, 'SAVED')}><ArchiveRestore />Restore</Button>
                <IconButton label={`Remove ${a.title} from pipeline`} size="sm" tone="danger" onClick={() => { setArchiveOpen(false); setDeleteApp(a); }}><Trash2 /></IconButton>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      <AddJobDialog
        open={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onAdded={() => {
          toast('Added to pipeline', 'success');
        }}
      />

      <ApplicationDetailsDialog
        key={detailsApp?.id}
        app={detailsApp}
        onClose={() => {
          setDetailsAppId(null);
          setFocusReplyForm(false);
        }}
        onStatusChange={setStatus}
        initialFocusLog={focusReplyForm}
      />

      <NudgeDialog
        app={nudgeApp}
        onClose={() => setNudgeApp(null)}
      />

      <Dialog
        open={Boolean(deleteApp)}
        onClose={() => setDeleteApp(null)}
        title="Remove this job?"
        description={deleteApp ? `${deleteApp.title} at ${deleteApp.company} will be removed from your pipeline.` : undefined}
        size="sm"
        footer={
          <>
            <Button onClick={() => setDeleteApp(null)}>Keep it</Button>
            <Button variant="danger" onClick={confirmDelete}>
              Remove
            </Button>
          </>
        }
      >
        <span className="sr-only">Confirm removal</span>
      </Dialog>

      <TrackerImportDialog
        open={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        existingApps={apps}
        onImportComplete={() => {}}
      />
    </Page>
  );
}

/* ---------- Board ---------- */

function Board({
  apps,
  total,
  query,
  layout = 'board',
  onStatus,
  onNudge,
  onReply,
  onDetails,
  onDelete,
  onAdd,
  onImport,
}: {
  apps: TrackedApplication[];
  total: number;
  query: string;
  layout?: 'board' | 'list';
  onStatus: (id: string, s: ApplicationStatus) => void;
  onNudge: (a: TrackedApplication) => void;
  onReply: (a: TrackedApplication) => void;
  onDetails: (a: TrackedApplication) => void;
  onDelete: (a: TrackedApplication) => void;
  onAdd: () => void;
  onImport?: () => void;
}) {
  const [over, setOver] = useState<ApplicationStatus | null>(null);
  const grouped = useMemo(() => groupByStatus(apps), [apps]);
  if (total === 0) {
    return (
      <EmptyState
        icon={<KanbanSquare />}
        title="Your pipeline is empty"
        body="Every application lives here, from the jobs you save to the offers you get, with follow-up reminders. Save a posting from Jobs, or add one you applied to elsewhere; the extension can add them when you apply."
        action={
          <>
            <Button variant="primary" onClick={onAdd}>
              <Plus />
              Add a job
            </Button>
            {onImport && (
              <Button onClick={onImport}>
                <Upload />
                Import
              </Button>
            )}
            <Button asChild>
              <NavLink to="/">Browse jobs</NavLink>
            </Button>
          </>
        }
      />
    );
  }
  if (apps.length === 0) {
    return <EmptyState icon={<Search />} title={`Nothing matches “${query}”`} body="Try a company name or a job title." />;
  }

  return (
    <>
      {/* Board on wide screens (when layout === 'board') */}
      {layout === 'board' ? (
        <div className="hidden lg:grid flex-1 min-h-0 grid-cols-4 gap-4 pb-2">
          {BOARD_STAGES.map((status) => {
            const col = grouped[status];
            return (
              <section
                key={status}
                aria-labelledby={`col-${status}`}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(DRAG_TYPE)) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setOver(status);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const id = e.dataTransfer.getData(DRAG_TYPE);
                  const dragged = apps.find((a) => a.id === id);
                  if (dragged && dragged.status !== status) onStatus(id, status);
                }}
                className={cn('flex min-w-0 flex-col rounded-md bg-muted/50 transition-shadow', over === status && 'ring-2 ring-ring')}
              >
                <h2 id={`col-${status}`} className="flex items-center gap-2 px-4 pt-3.5 pb-2 text-sm font-medium text-foreground">
                  <StatusDot status={status} />
                  {STATUS_CONFIG[status].label}
                  <span className="tabular-nums text-muted-foreground">{col.length}</span>
                </h2>
                <ul className="flex-1 space-y-2.5 overflow-y-auto px-2.5 pb-2.5">
                  {col.length === 0 ? (
                    <li className="flex flex-col items-center justify-center rounded-xs border border-dashed border-border/70 py-8 px-4 text-center">
                      <p className="text-xs text-muted-foreground font-light">No {STATUS_CONFIG[status].label.toLowerCase()} jobs</p>
                      <p className="mt-0.5 text-xs text-muted-foreground/60">Drag cards here</p>
                    </li>
                  ) : (
                    col.map((app) => (
                      <PipelineCard
                        key={app.id}
                        app={app}
                        onStatus={onStatus}
                        onNudge={onNudge}
                        onReply={onReply}
                        onDelete={onDelete}
                        onDetails={onDetails}
                        isList={false}
                      />
                    ))
                  )}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        /* Wide list view when layout === 'list' */
        <div className="hidden lg:block space-y-6 max-w-4xl pb-4">
          {BOARD_STAGES.map((status) => {
            const col = grouped[status];
            return (
              <section key={status} aria-labelledby={`wide-list-${status}`}>
                <h2 id={`wide-list-${status}`} className="mb-2.5 flex items-center gap-2 text-sm font-medium">
                  <StatusBadge status={status} className="text-foreground" />
                  <span className="tabular-nums text-muted-foreground">{col.length}</span>
                </h2>
                {col.length === 0 ? (
                  <p className="text-xs text-muted-foreground/70 italic pl-1 mb-4">No jobs in this stage</p>
                ) : (
                  <ul className="space-y-2.5 mb-6">
                    {col.map((app) => (
                      <PipelineCard
                        key={app.id}
                        app={app}
                        onStatus={onStatus}
                        onNudge={onNudge}
                        onReply={onReply}
                        onDelete={onDelete}
                        onDetails={onDetails}
                        isList={true}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Grouped list below lg */}
      <div className="lg:hidden space-y-6">
        {BOARD_STAGES.map((status) => {
          const col = grouped[status];
          if (col.length === 0) return null;
          return (
            <section key={status} aria-labelledby={`list-${status}`}>
              <h2 id={`list-${status}`} className="mb-2 flex items-center gap-2 text-sm font-medium">
                <StatusBadge status={status} className="text-foreground" />
                <span className="tabular-nums text-muted-foreground">{col.length}</span>
              </h2>
              <ul className="space-y-2">
                {col.map((app) => (
                  <PipelineCard
                    key={app.id}
                    app={app}
                    onStatus={onStatus}
                    onNudge={onNudge}
                    onReply={onReply}
                    onDelete={onDelete}
                    onDetails={onDetails}
                    isList={true}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

function PipelineCard({
  app,
  onStatus,
  onNudge,
  onReply,
  onDelete,
  onDetails,
  isList = false,
}: {
  app: TrackedApplication;
  onStatus: (id: string, s: ApplicationStatus) => void;
  onNudge: (a: TrackedApplication) => void;
  onReply: (a: TrackedApplication) => void;
  onDelete: (a: TrackedApplication) => void;
  onDetails: (a: TrackedApplication) => void;
  isList?: boolean;
}) {
  const needsNudge = (app.status === 'APPLIED' || app.status === 'INTERVIEWING') && !app.followedUp && daysUntilFollowUp(app) <= 2;
  const replies = app.replies ?? [];
  const latest = latestReply(replies);
  const postingUrl = safeHttpUrl(app.url);

  return (
    <li
      draggable={!isList}
      onDragStart={(e) => {
        if (isList) return;
        e.dataTransfer.setData(DRAG_TYPE, app.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className={cn(
        'group rounded-md border border-border bg-card p-3.5 shadow-sm transition-all hover:border-foreground/20 hover:shadow-xs focus-within:ring-2 focus-within:ring-ring',
        !isList && 'lg:cursor-grab lg:active:cursor-grabbing'
      )}
    >
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => onDetails(app)}
          aria-label={`Open details for ${app.title} at ${app.company}`}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-xs text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CompanyLogo name={app.company} size={32} className="mt-0.5 shrink-0 rounded-xs" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium leading-snug text-foreground">{app.title}</span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {app.company}
              {app.location && <> · {app.location}</>}
            </span>
            {app.salary && <span className="mt-1 block text-xs font-medium text-foreground">{app.salary}</span>}
          </span>
        </button>
        {postingUrl && (
          <a
            href={postingUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${app.company} posting in a new tab`}
            title={`Open ${app.company} posting`}
            className="relative hit -mr-1.5 -mt-1.5 inline-flex h-8 w-8 max-sm:h-10 max-sm:w-10 shrink-0 items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <ExternalLink className="size-4" />
          </a>
        )}
      </div>

      {needsNudge && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onNudge(app);
          }}
          className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-tint-yellow px-2.5 py-1 text-xs font-medium text-foreground hover:underline underline-offset-2 cursor-pointer"
        >
          <Mail className="size-3.5" />
          Follow-up due
        </button>
      )}

      {replies.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDetails(app);
              }}
              className="inline-flex items-center gap-1 rounded-full bg-muted hover:bg-muted/80 px-2 py-0.5 text-xs font-medium text-foreground transition-colors cursor-pointer"
              title="View reply history"
            >
              <MessageSquareReply className="size-3 text-muted-foreground" />
              <span>{replies.length === 1 ? '1 reply' : `${replies.length} replies`}</span>
            </button>
            {latest && (
              <span className="text-xs text-muted-foreground font-light">
                {replyLabel(latest.type)} · {fmtDay(latest.date)}
              </span>
            )}
          </div>
          {latest?.notes && (
            <p
              className="text-xs font-light text-muted-foreground line-clamp-1 italic cursor-help"
              title={latest.notes}
            >
              “{latest.notes}”
            </p>
          )}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <div>
          <StatusMenu
            value={app.status}
            onChange={(s) => onStatus(app.id, s)}
            label={`Move ${app.title} at ${app.company} to another stage, now ${STATUS_CONFIG[app.status].label}`}
            className="-ml-1"
          />
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="shrink-0 whitespace-nowrap text-muted-foreground/80">{fmtDay(app.appliedDate)}</span>
          {isList ? (
            <Button
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onReply(app);
              }}
              title="Log reply"
              className="cursor-pointer"
            >
              <MessageSquareReply className="size-3.5" />
              <span>Log reply</span>
            </Button>
          ) : (
            <IconButton
              label="Log reply"
              aria-label={`Log reply for ${app.title} at ${app.company}`}
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onReply(app);
              }}
              className="cursor-pointer hover:text-foreground hover:bg-muted"
            >
              <MessageSquareReply />
            </IconButton>
          )}
          <IconButton
            label={`Remove ${app.title} from pipeline`}
            size="sm"
            tone="danger"
            className="[@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(app);
            }}
          >
            <Trash2 />
          </IconButton>
        </div>
      </div>
    </li>
  );
}

/* ---------- Follow-ups ---------- */

function FollowUps({ apps, onNudge }: { apps: TrackedApplication[]; onNudge: (a: TrackedApplication) => void }) {
  const groups = useMemo(() => groupFollowUps(apps), [apps]);
  // Opens on the first queue with something in it (applications can load after the first render); a click wins.
  const [picked, setBucket] = useState<'overdue' | 'due' | 'upcoming' | null>(null);
  const bucket = picked ?? (groups.overdue.length ? 'overdue' : groups.due.length || !groups.upcoming.length ? 'due' : 'upcoming');
  const toast = useToast();
  const list = groups[bucket];

  const markDone = (id: string) => {
    updateApplicationFollowUp(id, true);
    toast('Marked as followed up', 'success');
  };
  const snooze = (id: string, days: number) => {
    snoozeApplicationFollowUp(id, days);
    toast(`Snoozed ${days} days`);
  };

  return (
    // The queue keeps a reading width; the empty state below centres on the whole page like the other tabs.
    <div>
      <SegmentedControl
        ariaLabel="Follow-up queue"
        value={bucket}
        onChange={setBucket}
        options={[
          { value: 'overdue', label: 'Overdue', count: groups.overdue.length },
          { value: 'due', label: 'Due soon', count: groups.due.length },
          { value: 'upcoming', label: 'Upcoming', count: groups.upcoming.length },
        ]}
        className="mb-4"
      />
      {list.length === 0 ? (
        <EmptyState
          icon={<CalendarClock />}
          title={bucket === 'upcoming' ? 'Nothing scheduled' : 'Nothing to follow up on'}
          body="Jobs you apply to get a follow-up reminder three days later."
          compact
        />
      ) : (
        <ul className="max-w-[760px] divide-y divide-border rounded-md border border-border bg-card">
          {list.map((app) => {
            const d = daysUntilFollowUp(app);
            const target = followUpTarget(app);
            return (
              <li key={app.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-foreground">{app.title}</h3>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {app.company} · applied {fmtDay(app.appliedDate)} ·{' '}
                    {d < 0 ? `${Math.abs(d)} ${Math.abs(d) === 1 ? 'day' : 'days'} overdue` : d === 0 ? 'due today' : `due in ${d} ${d === 1 ? 'day' : 'days'}`}
                  </p>
                  {app.notes && <p className="mt-1 text-sm text-foreground/80">{app.notes}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <input
                    type="date"
                    aria-label={`Follow-up date for ${app.title} at ${app.company}`}
                    value={Number.isFinite(target) ? new Date(target - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : ''}
                    onChange={(e) => setApplicationFollowUpDate(app.id, e.target.value)}
                    className="h-8 rounded-sm border border-border bg-card px-2 text-sm text-foreground"
                  />
                  <Button size="sm" onClick={() => downloadFollowUpIcs(app)} title="Download a calendar event (.ics)">
                    <CalendarClock />
                    Calendar
                  </Button>
                  <Button size="sm" onClick={() => snooze(app.id, 3)}>
                    Snooze 3d
                  </Button>
                  <Button size="sm" onClick={() => onNudge(app)}>
                    <Mail />
                    Email
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => markDone(app.id)}>
                    <Check />
                    Done
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ---------- Stats ---------- */

function Stats({ apps }: { apps: TrackedApplication[] }) {
  const s = useMemo(() => {
    const count = (st: ApplicationStatus) => apps.filter((a) => a.status === st).length;
    const applied = count('APPLIED');
    const interviewing = count('INTERVIEWING');
    const offers = count('OFFER');
    const submitted = applied + interviewing + offers;
    const responseRate = submitted > 0 ? Math.round(((interviewing + offers) / submitted) * 100) : null;
    const companies: Record<string, number> = {};
    for (const a of apps) companies[a.company || 'Other'] = (companies[a.company || 'Other'] || 0) + 1;
    const top = Object.entries(companies).sort((a, b) => b[1] - a[1]).slice(0, 6);
    return { total: apps.length, saved: count('SAVED'), applied, interviewing, offers, archived: count('ARCHIVED'), submitted, responseRate, top };
  }, [apps]);

  if (s.total === 0) {
    return <EmptyState icon={<KanbanSquare />} title="No numbers yet" body="Stats appear once your pipeline has a few jobs in it." compact />;
  }

  const stages: Array<[string, number]> = [
    ['Saved', s.saved],
    ['Applied', s.applied],
    ['Interviewing', s.interviewing],
    ['Offer', s.offers],
  ];
  const max = Math.max(1, ...stages.map(([, n]) => n));

  return (
    <div className="max-w-[760px] space-y-8">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <div>
          <dt className="text-sm text-muted-foreground">In pipeline</dt>
          <dd className="text-3xl font-semibold text-foreground">{s.total}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Submitted</dt>
          <dd className="text-3xl font-semibold text-foreground">{s.submitted}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Heard back</dt>
          <dd className="text-3xl font-semibold text-foreground">{s.responseRate === null ? '–' : `${s.responseRate}%`}</dd>
          {s.responseRate !== null && s.submitted < 5 && <p className="text-xs text-muted-foreground">from {s.submitted} applications</p>}
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Offers</dt>
          <dd className="text-3xl font-semibold text-foreground">{s.offers}</dd>
        </div>
      </dl>

      <section aria-labelledby="funnel-title">
        <h2 id="funnel-title" className="text-lg font-semibold text-foreground">
          Where jobs are
        </h2>
        <p className="mt-0.5 mb-4 text-sm text-muted-foreground">Count by stage. Archived jobs are not shown.</p>
        <ul className="space-y-3">
          {stages.map(([label, n]) => (
            <li key={label} className="grid grid-cols-[110px_1fr_32px] items-center gap-3 text-sm">
              <span className="text-foreground">{label}</span>
              <div className="h-5 rounded-full bg-muted" role="presentation">
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${(n / max) * 100}%` }} />
              </div>
              <span className="text-right tabular-nums font-medium text-foreground">{n}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="companies-title">
        <h2 id="companies-title" className="text-lg font-semibold text-foreground">
          Companies
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-md border border-border bg-card">
          {s.top.map(([company, n]) => (
            <li key={company} className="flex items-center justify-between px-4 py-2.5 text-sm">
              <span className="font-medium text-foreground">{company}</span>
              <span className="tabular-nums text-muted-foreground">
                {n} {n === 1 ? 'job' : 'jobs'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ---------- Dialogs ---------- */

function AddJobDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const [company, setCompany] = useState('');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [location, setLocation] = useState('');
  const [salary, setSalary] = useState('');
  const [status, setStatus] = useState<ApplicationStatus>('SAVED');
  const [errors, setErrors] = useState<{ company?: string; title?: string; url?: string }>({});
  const formId = 'add-job-form';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs = {
      company: company.trim() ? undefined : 'Enter the company name.',
      title: title.trim() ? undefined : 'Enter the job title.',
      url: url.trim() && !safeHttpUrl(url) ? 'Enter a full link starting with https://' : undefined,
    };
    setErrors(errs);
    if (errs.company || errs.title || errs.url) return;
    addTrackedApplication({
      company: company.trim(),
      title: title.trim(),
      url: url.trim(),
      location: location.trim() || undefined,
      salary: salary.trim() || undefined,
      status,
    });
    setCompany('');
    setTitle('');
    setUrl('');
    setLocation('');
    setSalary('');
    setStatus('SAVED');
    onAdded();
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a job"
      description="For postings you found or applied to outside the feed."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId}>
            Add to pipeline
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Company" error={errors.company}>
          <Input required value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Datadog" autoFocus />
        </Field>
        <Field label="Job title" error={errors.title}>
          <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Senior Backend Engineer" />
        </Field>
        <Field label="Posting URL" hint="Optional" error={errors.url} className="sm:col-span-2">
          <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://boards.greenhouse.io/…" />
        </Field>
        <Field label="Location">
          <Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Remote or a city" />
        </Field>
        <Field label="Salary">
          <Input value={salary} onChange={(e) => setSalary(e.target.value)} placeholder="$180k – $220k" />
        </Field>
        <Field label="Stage" className="sm:col-span-2">
          <Select value={status} onChange={(e) => setStatus(e.target.value as ApplicationStatus)}>
            {STATUS_ORDER.filter((s) => s !== 'ARCHIVED').map((s) => (
              <option key={s} value={s}>
                {STATUS_CONFIG[s].label}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

function ApplicationDetailsDialog({
  app,
  onClose,
  onStatusChange,
  initialFocusLog = false,
}: {
  app: TrackedApplication | null;
  onClose: () => void;
  onStatusChange: (id: string, s: ApplicationStatus) => void;
  initialFocusLog?: boolean;
}) {
  const [replyType, setReplyType] = useState<ReplyType>('INTERVIEW');
  const [replyDate, setReplyDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [replyNotes, setReplyNotes] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editType, setEditType] = useState<ReplyType>('INTERVIEW');
  const [editDate, setEditDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const toast = useToast();

  if (!app) return null;

  const sortedReplies = sortRepliesNewestFirst(app.replies);
  const totalEvents = sortedReplies.length + (app.appliedDate ? 1 : 0);

  const handleAddReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyDate) return;
    try {
      logApplicationReply(app.id, {
        type: replyType,
        date: replyDate,
        notes: replyNotes.trim() || undefined,
      });
      toast('Reply logged', 'success');
      setReplyNotes('');
      setReplyDate(new Date().toISOString().slice(0, 10));
    } catch (err) {
      toast(`Could not log the reply: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const startEdit = (entry: ReplyEntry) => {
    setEditingId(entry.id);
    setEditType(entry.type);
    setEditDate(entry.date);
    setEditNotes(entry.notes ?? '');
  };

  const handleSaveEdit = (e: React.FormEvent, entryId: string) => {
    e.preventDefault();
    if (!editDate) return;
    try {
      updateApplicationReply(app.id, entryId, {
        type: editType,
        date: editDate,
        notes: editNotes.trim() || undefined,
      });
      setEditingId(null);
      toast('Reply updated', 'success');
    } catch (err) {
      toast(`Could not update reply: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDeleteReply = async (entryId: string) => {
    if (!await confirmDialog('This removes the logged reply from your application timeline.', 'Delete', 'Delete reply?')) return;
    try {
      deleteApplicationReply(app.id, entryId);
      if (editingId === entryId) setEditingId(null);
      toast('Reply deleted');
    } catch (err) {
      toast(`Could not delete reply: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={
        <div className="flex items-center gap-3">
          <CompanyLogo name={app.company} size={36} className="shrink-0 rounded-xs" />
          <div className="min-w-0">
            <span className="block truncate text-base font-semibold text-foreground">{app.title}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {app.company}
              {app.location && <> · {app.location}</>}
              {app.salary && <> · {app.salary}</>}
            </span>
          </div>
        </div>
      }
      description={
        <span>
          Full application timeline and replies. Logging an interview, assessment, offer, or rejection moves the stage forward.
        </span>
      }
      footer={
        <Button onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-6 pt-1">
        {/* Stage & Meta bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-muted-foreground">Move to:</span>
            <StatusMenu
              value={app.status}
              onChange={(s) => onStatusChange(app.id, s)}
              label={`Move ${app.title} to another stage, now ${STATUS_CONFIG[app.status].label}`}
            />
          </div>
          <div className="flex items-center gap-3 text-muted-foreground">
            <span>{app.status !== 'SAVED' ? 'Applied' : 'Added'} {fmtDay(app.appliedDate)}</span>
            {safeHttpUrl(app.url) && (
              <a
                href={safeHttpUrl(app.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-xs text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>View posting</span>
                <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        </div>

        {/* Log Reply Form */}
        <section aria-labelledby="dialog-log-reply-heading" className="rounded-md border border-border bg-card p-4">
          <h3 id="dialog-log-reply-heading" className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <MessageSquareReply className="size-4" />
            Log reply
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Record a response from the employer. Stage moves forward automatically.
          </p>
          <form onSubmit={handleAddReply} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Reply type">
              <Select
                value={replyType}
                onChange={(e) => setReplyType(e.target.value as ReplyType)}
                autoFocus={initialFocusLog}
                className="h-10 font-normal border-border-strong"
              >
                {REPLY_TYPES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Date">
              <Input
                type="date"
                required
                value={replyDate}
                onChange={(e) => setReplyDate(e.target.value)}
                className="h-10 font-normal border-border-strong"
              />
            </Field>
            <Field
              label={
                <span className="inline-flex items-center gap-1.5">
                  <span>Notes</span>
                  <span className="text-xs font-normal text-muted-foreground">(optional)</span>
                </span>
              }
              className="sm:col-span-2"
            >
              <Textarea
                value={replyNotes}
                onChange={(e) => setReplyNotes(e.target.value)}
                placeholder="e.g. Recruiter phone screen scheduled for Thursday, asked about salary expectations and notice period..."
                maxLength={500}
                rows={2}
                className="font-normal"
              />
            </Field>
            <div className="sm:col-span-2 flex justify-end">
              <Button variant="primary" size="sm" type="submit">
                <Plus className="size-3.5" />
                Save reply
              </Button>
            </div>
          </form>
        </section>

        {/* Timeline */}
        <section aria-labelledby="dialog-timeline-heading" className="space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h3 id="dialog-timeline-heading" className="text-sm font-semibold text-foreground">
              Activity timeline
            </h3>
            <span className="text-xs text-muted-foreground tabular-nums">
              {sortedReplies.length} {sortedReplies.length === 1 ? 'reply' : 'replies'}
            </span>
          </div>

          {totalEvents === 0 ? (
            <div className="rounded-md border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
              No activity recorded yet.
            </div>
          ) : (
            <div className={cn('relative pl-6 space-y-4', totalEvents > 1 && 'before:absolute before:left-[6px] before:top-3 before:bottom-3 before:w-0.5 before:bg-border')}>
              {sortedReplies.map((r) => (
                <div key={r.id} className="relative group">
                  {/* Timeline dot */}
                  <div className="absolute -left-6 top-3 size-3.5 rounded-full border-2 border-card bg-foreground/70" />

                  {editingId === r.id ? (
                    <form
                      onSubmit={(e) => handleSaveEdit(e, r.id)}
                      className="rounded-md border border-border bg-muted/40 p-3 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Field label="Reply type">
                          <Select
                            value={editType}
                            onChange={(e) => setEditType(e.target.value as ReplyType)}
                            className="h-10 font-normal border-border-strong"
                          >
                            {REPLY_TYPES.map((t) => (
                              <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Date">
                          <Input
                            type="date"
                            required
                            value={editDate}
                            onChange={(e) => setEditDate(e.target.value)}
                            className="h-10 font-normal border-border-strong"
                          />
                        </Field>
                      </div>
                      <Field
                        label={
                          <span className="inline-flex items-center gap-1.5">
                            <span>Notes</span>
                            <span className="text-xs font-normal text-muted-foreground">(optional)</span>
                          </span>
                        }
                      >
                        <Textarea
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          maxLength={500}
                          rows={2}
                          className="font-normal"
                        />
                      </Field>
                      <div className="flex justify-end gap-2">
                        <Button size="sm" type="button" onClick={() => setEditingId(null)}>
                          Cancel
                        </Button>
                        <Button size="sm" variant="primary" type="submit">
                          Save changes
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <div className="rounded-md border border-border bg-card p-3 shadow-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Chip tone={replyChipTone(r.type)} size="sm">
                            {replyLabel(r.type)}
                          </Chip>
                          <span className="text-xs text-muted-foreground font-light">
                            {fmtDay(r.date)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 opacity-90 group-hover:opacity-100 transition-opacity">
                          <IconButton
                            label="Edit reply"
                            size="sm"
                            onClick={() => startEdit(r)}
                            className="hover:text-foreground hover:bg-muted"
                          >
                            <Pencil />
                          </IconButton>
                          <IconButton
                            label="Delete reply"
                            size="sm"
                            tone="danger"
                            onClick={() => handleDeleteReply(r.id)}
                          >
                            <Trash2 />
                          </IconButton>
                        </div>
                      </div>
                      {r.notes ? (
                        <p className="mt-2 whitespace-pre-wrap text-sm text-foreground/90 font-normal leading-relaxed rounded-xs bg-muted/30 p-2.5 border border-border/40">
                          {r.notes}
                        </p>
                      ) : (
                        <p className="mt-1.5 text-xs text-muted-foreground/70 italic">
                          No notes recorded
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {/* Initial timeline event at bottom */}
              {app.appliedDate && (
                <div className="relative group">
                  <div className="absolute -left-6 top-3 size-3.5 rounded-full border-2 border-card bg-dot-blue" />
                  <div className="rounded-md border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-foreground">Application added</span>
                      <span>{fmtDay(app.appliedDate)}</span>
                    </div>
                    <p className="mt-0.5">Stage set to {STATUS_CONFIG[app.status]?.label ?? app.status}</p>
                    {app.notes && (
                      <p className="mt-2 whitespace-pre-wrap text-foreground/80 font-normal italic border-t border-border/40 pt-2">
                        Note: {app.notes}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}

function NudgeDialog({ app, onClose }: { app: TrackedApplication | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const profile = useMemo(() => getStoredProfile(), []);
  if (!app) return null;
  const email = nudgeEmail(app, profile);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      toast('Email copied', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy', 'error');
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Follow up with ${app.company}`}
      description={`${app.title}, applied ${fmtDay(app.appliedDate)}`}
      size="lg"
      footer={
        <>
          <Button
            onClick={() => {
              snoozeApplicationFollowUp(app.id, 3);
              onClose();
              toast('Snoozed 3 days');
            }}
          >
            Snooze 3d
          </Button>
          <Button
            onClick={() => {
              snoozeApplicationFollowUp(app.id, 7);
              onClose();
              toast('Snoozed 7 days');
            }}
          >
            Snooze 7d
          </Button>
          <span className="flex-1" />
          <Button onClick={copy}>
            {copied ? <Check className="text-success" /> : <Copy />}
            {copied ? 'Copied' : 'Copy email'}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              updateApplicationFollowUp(app.id, true);
              onClose();
              toast('Marked as followed up', 'success');
            }}
          >
            Mark followed up
          </Button>
        </>
      }
    >
      <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-sm border border-border bg-muted/60 p-4 font-sans text-base leading-relaxed text-foreground">{email}</pre>
    </Dialog>
  );
}
