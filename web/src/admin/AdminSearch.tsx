import { PageSkeleton } from '../components/ui/skeleton';
import { adminMeili } from './api';
import { Err, Pill, Stat, Table, Td, num, useLoad, when } from './AdminKit';
import { formatDrift, formatLag, runDuration, searchStatus, type SearchStatus } from './searchLogic';

const TONE: Record<SearchStatus, 'ok' | 'warn' | 'bad'> = { Healthy: 'ok', 'Catching up': 'warn', Behind: 'bad', Down: 'bad' };
const RUN_TONE = (s: string) => (s === 'ok' ? 'ok' : s === 'error' || s === 'timeout' ? 'bad' : 'muted') as 'ok' | 'bad' | 'muted';

/** Meilisearch sync health: one status pill, the numbers behind it, and the recent sync and reconcile runs. Refreshes with the header. */
export function AdminSearch() {
  const { data: m, error } = useLoad(adminMeili);
  if (error) return <Err>{error}</Err>;
  if (!m) return <PageSkeleton label="Loading search" />;
  const status = searchStatus(m);
  const runs = m.runs ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">Search sync</span>
          <Pill tone={TONE[status]}>{status}</Pill>
          {m.index && <span className="text-sm text-muted-foreground">Index {m.index}</span>}
        </div>
        {!m.enabled && <p className="text-sm text-muted-foreground">Meilisearch is not enabled on the API.</p>}
        {m.last_error && <Err>{m.last_error}</Err>}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Visible jobs in Postgres" value={num(m.postgres_docs)} sub="all countries" />
          <Stat label="Jobs in Meilisearch" value={num(m.doc_count)} sub={m.index ? `index ${m.index}` : undefined} />
          {/* postgres_docs counts every country; an index that holds one country (jobs_in = India) is not a sync gap. */}
          <Stat label="Difference" value={formatDrift(m.drift)} sub={m.index && m.index !== 'jobs' ? 'all countries minus this index (not a sync gap)' : 'Postgres minus Meilisearch'} />
          <Stat label="Lag" value={formatLag(m.lag_seconds)} sub={m.last_sync_at ? `last sync ${when(m.last_sync_at)}` : undefined} />
          <Stat label="Pending changes" value={num(m.pending_changes)} sub="changed in Postgres, not yet copied" />
          <Stat label="Queue" value={num(m.enqueued_tasks)} sub="tasks waiting in Meilisearch" />
          <Stat label="Indexing" value={m.is_indexing == null ? '-' : m.is_indexing ? 'Yes' : 'No'} />
        </div>
        <p className="text-sm text-muted-foreground">
          Lag is how far behind search can be: search shows changes made in Postgres up to this long ago. Under 5 minutes is healthy; 6 hours or more is behind.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Recent runs</h2>
        <Table head={['Job', 'Status', 'Started', 'Duration', 'Error']}>
          {runs.map((r, i) => (
            <tr key={i}>
              <Td>{r.job}</Td>
              <Td><Pill tone={RUN_TONE(r.status)}>{r.status}</Pill></Td>
              <Td>{when(r.started_at)}</Td>
              <Td className="tabular-nums">{runDuration(r.started_at, r.finished_at)}</Td>
              <Td className="max-w-xl truncate !whitespace-normal">{r.error ?? '-'}</Td>
            </tr>
          ))}
        </Table>
        {runs.length === 0 && <p className="text-sm text-muted-foreground">No sync runs recorded yet.</p>}
      </section>
    </div>
  );
}
