import { useMemo, useRef, useState } from 'react';
import { NavLink, useSearchParams } from 'react-router-dom';
import { Plus, ExternalLink, Trash2, Mail, Copy, Check, Search, CalendarClock, KanbanSquare, Archive, ArchiveRestore, Upload, Download, ChevronDown, MessageSquareReply } from 'lucide-react';
import { Button } from '../components/ui/button';
import { IconButton } from '../components/ui/icon-button';
import { Dialog } from '../components/ui/dialog';
import { Popover } from '../components/ui/popover';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { ExtensionCounter } from '../components/ExtensionCounter';
import { EmptyState } from '../components/ui/empty-state';
import { SegmentedControl } from '../components/ui/segmented';
import { StatusBadge, StatusDot } from '../components/ui/status-badge';
import { CompanyLogo } from '../components/CompanyLogo';
import { StatusMenu } from '../components/ui/status-menu';
import { useToast } from '../components/ui/toast';
import { Page, PageHeader } from '../components/ui/page';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useEvaluations } from '../lib/evaluations';
import { applicationsToCsv } from '../lib/trackerIo';
import { TrackerImportDialog } from '../components/TrackerImportDialog';
import { groupFollowUps, nudgeEmail, daysUntilFollowUp } from '../lib/followups';
import {
  updateApplicationStatus,
  updateApplicationFollowUp,
  snoozeApplicationFollowUp,
  deleteTrackedApplication,
  addTrackedApplication,
  logApplicationReply,
  getStoredProfile,
} from '../lib/profileStorage';
import { REPLY_TYPES, replyLabel, latestReply } from '../lib/replies';
import { STATUS_ORDER, STATUS_CONFIG, type TrackedApplication, type ApplicationStatus, type ReplyType } from '../types/tracker';
import { cn } from '../lib/utils';

type Tab = 'board' | 'followups' | 'stats';

/** The board shows these four; Archived lives behind the header button. */
const BOARD_STAGES = STATUS_ORDER.filter((s) => s !== 'ARCHIVED');
const DRAG_TYPE = 'application/x-careeragent-job';

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function Pipeline({ tab }: { tab: Tab }) {
  const [apps, refresh] = useStoredApplications();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get('q') || '';
  const evaluations = useEvaluations();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);
  const exportAnchorRef = useRef<HTMLButtonElement>(null);
  const [nudgeApp, setNudgeApp] = useState<TrackedApplication | null>(null);
  const [replyApp, setReplyApp] = useState<TrackedApplication | null>(null);
  const [deleteApp, setDeleteApp] = useState<TrackedApplication | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const toast = useToast();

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
    } finally {
      refresh(); // re-reads the store, so a failed move snaps back
    }
  };
  const confirmDelete = () => {
    if (!deleteApp) return;
    deleteTrackedApplication(deleteApp.id);
    setDeleteApp(null);
    refresh();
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
              'inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-base font-medium transition-colors',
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
              <Button onClick={() => setArchiveOpen(true)}>
                <Archive />
                Archived ({apps.filter((a) => a.status === 'ARCHIVED').length})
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
      {import.meta.env.VITE_APP_MODE !== 'selfhosted' && <ExtensionCounter />}

      {tab === 'board' && (
        <Board apps={filtered} total={apps.length} query={query} onStatus={setStatus} onNudge={setNudgeApp} onReply={setReplyApp} onDelete={setDeleteApp} onAdd={() => setIsAddOpen(true)} onImport={() => setIsImportOpen(true)} />
      )}
      {tab === 'followups' && <FollowUps apps={apps} refresh={refresh} onNudge={setNudgeApp} />}
      {tab === 'stats' && <Stats apps={apps} />}

      <Dialog open={archiveOpen} onClose={() => setArchiveOpen(false)} title="Archived jobs" description="Restore a job to put it back on the board under Saved.">
        {apps.filter((a) => a.status === 'ARCHIVED').length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is archived.</p>
        ) : (
          <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
            {apps.filter((a) => a.status === 'ARCHIVED').map((a) => (
              <li key={a.id} className="flex items-center gap-3 rounded-md border border-border bg-card p-3">
                <CompanyLogo name={a.company} size={28} className="shrink-0 rounded-xs" />
                <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium text-foreground">{a.title}</span><span className="block truncate text-muted-foreground">{a.company}</span></span>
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
          refresh();
          toast('Added to pipeline', 'success');
        }}
      />

      <ReplyDialog key={replyApp?.id} app={replyApp} onClose={() => setReplyApp(null)} onSaved={refresh} />

      <NudgeDialog
        app={nudgeApp}
        onClose={() => setNudgeApp(null)}
        onChanged={refresh}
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
        onImportComplete={refresh}
      />
    </Page>
  );
}

/* ---------- Board ---------- */

function Board({ apps, total, query, onStatus, onNudge, onReply, onDelete, onAdd, onImport }: {
  apps: TrackedApplication[];
  total: number;
  query: string;
  onStatus: (id: string, s: ApplicationStatus) => void;
  onNudge: (a: TrackedApplication) => void;
  onReply: (a: TrackedApplication) => void;
  onDelete: (a: TrackedApplication) => void;
  onAdd: () => void;
  onImport?: () => void;
}) {
  const [over, setOver] = useState<ApplicationStatus | null>(null);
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
      {/* Board on wide screens */}
      <div className="hidden lg:grid flex-1 min-h-0 grid-cols-4 gap-4 pb-2">
        {BOARD_STAGES.map((status) => {
          const col = apps.filter((a) => a.status === status);
          return (
            <section
              key={status}
              aria-labelledby={`col-${status}`}
              onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(status); } }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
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
                {col.map((app) => (
                  <PipelineCard key={app.id} app={app} onStatus={onStatus} onNudge={onNudge} onReply={onReply} onDelete={onDelete} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {/* Grouped list below lg */}
      <div className="lg:hidden space-y-6">
        {BOARD_STAGES.map((status) => {
          const col = apps.filter((a) => a.status === status);
          if (col.length === 0) return null;
          return (
            <section key={status} aria-labelledby={`list-${status}`}>
              <h2 id={`list-${status}`} className="mb-2 flex items-center gap-2 text-sm font-medium">
                <StatusBadge status={status} className="text-foreground" />
                <span className="tabular-nums text-muted-foreground">{col.length}</span>
              </h2>
              <ul className="space-y-2">
                {col.map((app) => (
                  <PipelineCard key={app.id} app={app} onStatus={onStatus} onNudge={onNudge} onReply={onReply} onDelete={onDelete} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

function PipelineCard({ app, onStatus, onNudge, onReply, onDelete }: {
  app: TrackedApplication;
  onStatus: (id: string, s: ApplicationStatus) => void;
  onNudge: (a: TrackedApplication) => void;
  onReply: (a: TrackedApplication) => void;
  onDelete: (a: TrackedApplication) => void;
}) {
  const needsNudge = (app.status === 'APPLIED' || app.status === 'INTERVIEWING') && !app.followedUp && daysUntilFollowUp(app) <= 2;
  const latest = latestReply(app.replies);
  return (
    <li
      draggable
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, app.id); e.dataTransfer.effectAllowed = 'move'; }}
      className="group rounded-md border border-border bg-card p-3.5 shadow-sm lg:cursor-grab lg:active:cursor-grabbing"
    >
      <div className="flex items-start gap-3">
        <CompanyLogo name={app.company} size={32} className="mt-0.5 shrink-0 rounded-xs" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium leading-snug text-foreground">{app.title}</h3>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {app.company}
            {app.location && <> · {app.location}</>}
          </p>
          {app.salary && <p className="mt-1 text-xs font-medium text-foreground">{app.salary}</p>}
        </div>
        {app.url && (
          <IconButton label={`Open ${app.company} posting`} size="sm" className="-mr-1.5 -mt-1.5 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => window.open(app.url, '_blank', 'noopener')}>
            <ExternalLink />
          </IconButton>
        )}
      </div>
      {needsNudge && (
        <button type="button" onClick={() => onNudge(app)} className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-tint-yellow px-2.5 py-1 text-xs font-medium text-foreground hover:underline underline-offset-2 cursor-pointer">
          <Mail className="size-3.5" />
          Follow-up due
        </button>
      )}
      {latest && (
        <p className="mt-2 text-xs font-light text-muted-foreground">
          {replyLabel(latest.type)} · {fmtDay(latest.date)}
          {latest.notes && <> · <span className="line-clamp-1">{latest.notes}</span></>}
        </p>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <StatusMenu value={app.status} onChange={(s) => onStatus(app.id, s)} label={`Stage of ${app.title} at ${app.company}`} className="-ml-1" />
        <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
          <span className="shrink-0 whitespace-nowrap">{fmtDay(app.appliedDate)}</span>
          <IconButton label={`Log reply for ${app.title} at ${app.company}`} size="sm" onClick={() => onReply(app)}>
            <MessageSquareReply />
          </IconButton>
          <IconButton label={`Remove ${app.title} from pipeline`} size="sm" tone="danger" className="[@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => onDelete(app)}>
            <Trash2 />
          </IconButton>
        </div>
      </div>
    </li>
  );
}

/* ---------- Follow-ups ---------- */

function FollowUps({ apps, refresh, onNudge }: { apps: TrackedApplication[]; refresh: () => void; onNudge: (a: TrackedApplication) => void }) {
  const groups = useMemo(() => groupFollowUps(apps), [apps]);
  // Opens on the first queue with something in it (applications can load after the first render); a click wins.
  const [picked, setBucket] = useState<'overdue' | 'due' | 'upcoming' | null>(null);
  const bucket = picked ?? (groups.overdue.length ? 'overdue' : groups.due.length || !groups.upcoming.length ? 'due' : 'upcoming');
  const toast = useToast();
  const list = groups[bucket];

  const markDone = (id: string) => {
    updateApplicationFollowUp(id, true);
    refresh();
    toast('Marked as followed up', 'success');
  };
  const snooze = (id: string, days: number) => {
    snoozeApplicationFollowUp(id, days);
    refresh();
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
  const [status, setStatus] = useState<ApplicationStatus>('APPLIED');
  const formId = 'add-job-form';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!company.trim() || !title.trim()) return;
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
    setStatus('APPLIED');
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
      <form id={formId} onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Company">
          <Input required value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Datadog" autoFocus />
        </Field>
        <Field label="Job title">
          <Input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Senior Backend Engineer" />
        </Field>
        <Field label="Posting URL" hint="Optional" className="sm:col-span-2">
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

function ReplyDialog({ app, onClose, onSaved }: { app: TrackedApplication | null; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<ReplyType>('INTERVIEW');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const toast = useToast();
  if (!app) return null;
  const formId = 'log-reply-form';
  const log = [...(app.replies ?? [])].reverse();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!date) return;
    try {
      logApplicationReply(app.id, { type, date, notes: notes.trim() || undefined });
      toast('Reply logged', 'success');
    } catch (err) {
      toast(`Could not log the reply: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    onSaved();
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Log reply"
      description={`${app.title} at ${app.company}. Interview, assessment, offer and rejection replies move the stage forward.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId}>Save reply</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Reply">
          <Select value={type} onChange={(e) => setType(e.target.value as ReplyType)} autoFocus>
            {REPLY_TYPES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Notes" hint="Optional" className="sm:col-span-2">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </Field>
      </form>
      {log.length > 0 && (
        <section aria-label="Reply log" className="mt-5 border-t border-border pt-4">
          <h3 className="mb-2 text-sm font-medium text-foreground">Logged replies</h3>
          <ul className="space-y-1.5 text-sm font-light text-muted-foreground">
            {log.map((r) => (
              <li key={r.id}>
                <span className="text-foreground">{replyLabel(r.type)}</span> · {fmtDay(r.date)}
                {r.notes && <> · {r.notes}</>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Dialog>
  );
}

function NudgeDialog({ app, onClose, onChanged }: { app: TrackedApplication | null; onClose: () => void; onChanged: () => void }) {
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
              onChanged();
              onClose();
              toast('Snoozed 3 days');
            }}
          >
            Snooze 3d
          </Button>
          <Button
            onClick={() => {
              snoozeApplicationFollowUp(app.id, 7);
              onChanged();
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
              onChanged();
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
