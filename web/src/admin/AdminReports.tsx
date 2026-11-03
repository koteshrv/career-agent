import { Fragment, useEffect, useState } from 'react';
import { Page, PageHeader } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { ApiError } from '../lib/saas/client';
import { listAdminReports, type AdminReport } from './api';

/** Not linked anywhere. Signed-in only; the API decides who is an admin (403). */
export function AdminReports({ embedded = false }: { embedded?: boolean } = {}) {
  const [items, setItems] = useState<AdminReport[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: string) => {
    setBusy(true);
    setError(null);
    try {
      const { items: next } = await listAdminReports(before);
      setItems((cur) => (before ? [...cur, ...next] : next));
      setMore(next.length >= 50);
    } catch (e) {
      setError(e instanceof ApiError && (e.status === 403 || e.status === 404) ? 'Not authorised.' : e instanceof Error ? e.message : 'Could not load.');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const Wrap = embedded ? Fragment : Page;
  return (
    <Wrap {...(embedded ? {} : { width: 'wide' as const, footer: false })}>
      {!embedded && <PageHeader title="Reports" description="Feedback and job reports, newest first." />}
      {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
      <ul className="mt-4 divide-y divide-border">
        {items.map((r) => (
          <li key={`${r.source}-${r.id}`} className="py-3 text-sm">
            <p className="text-xs text-muted-foreground">
              {new Date(r.created_at).toLocaleString()} · {r.source === 'job_report' ? 'job report' : 'feedback'} · {r.kind_or_reason}
              {r.user_email && ` · ${r.user_email}`}
            </p>
            {r.message && <p className="mt-1 whitespace-pre-wrap break-words text-foreground">{r.message}</p>}
            {r.job && <p className="mt-1 text-muted-foreground">{r.job.title}, {r.job.company} · <a href={r.job.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">posting</a></p>}
            {r.page_url && <p className="mt-1 break-all text-xs text-muted-foreground">{r.page_url}</p>}
          </li>
        ))}
      </ul>
      {!busy && !error && items.length === 0 && <p className="mt-4 text-sm text-muted-foreground">Nothing yet.</p>}
      {more && !error && <Button className="mt-4" disabled={busy} onClick={() => load(items[items.length - 1].created_at)}>{busy ? 'Loading' : 'Load more'}</Button>}
    </Wrap>
  );
}
