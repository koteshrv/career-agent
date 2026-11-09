import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trash2, Pencil } from 'lucide-react';
import { Page, PageHeader, Section } from '../components/ui/page';
import { EmptyState } from '../components/ui/empty-state';
import { IconButton } from '../components/ui/icon-button';
import { CompanyLogo } from '../components/CompanyLogo';
import { useToast } from '../components/ui/toast';
import { ApiError, saas } from '../lib/saas/client';
import { useFollows, useSearchAlerts } from '../lib/saas/hooks';
import { LIMIT_MESSAGES, newBadgeText, pushLocked, pushNotice, type AlertState } from '../lib/alerts';
import { paramsFromSaved } from '../lib/savedSearch';

function NewBadge({ row }: { row: AlertState }) {
  const text = newBadgeText(row);
  return text ? <span className="shrink-0 rounded-full bg-tint-blue px-2 py-0.5 text-xs font-medium text-foreground">{text}</span> : null;
}

function PushSwitch({ row, label, onChange }: { row: AlertState; label: string; onChange: (push: boolean) => void }) {
  const notice = pushNotice(row);
  return (
    <div className="flex flex-col items-end gap-0.5 text-right">
      <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
        Instant alerts
        <input type="checkbox" role="switch" aria-label={label} checked={row.push && !pushLocked(row)} disabled={pushLocked(row)} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-primary" />
      </label>
      {notice && <Link to={notice.to} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">{notice.text}</Link>}
    </div>
  );
}

export function Following() {
  const toast = useToast();
  const navigate = useNavigate();
  const follows = useFollows();
  const alerts = useSearchAlerts();
  const [renaming, setRenaming] = useState<string | null>(null);
  const fail = (what: string) => (e: unknown) => toast(e instanceof ApiError && e.code === 'limit_reached' ? LIMIT_MESSAGES.follow : `Could not ${what}.`, 'error');

  const openCompany = async (id: string, company: string) => {
    void saas().markFollowSeen(id).then(() => follows.mutate()).catch(() => {});
    navigate(`/jobs?${new URLSearchParams({ company })}`);
  };
  const openAlert = (id: string, params: Record<string, string>) => {
    void saas().markSearchAlertSeen(id).then(() => alerts.mutate()).catch(() => {});
    navigate(`/jobs?${paramsFromSaved(params)}`);
  };
  const rename = async (id: string, name: string) => {
    setRenaming(null);
    await saas().updateSearchAlert(id, { name: name.trim() || null }).then(() => alerts.mutate()).catch(fail('rename the alert'));
  };

  return (
    <Page>
      <PageHeader title="Following" description="Companies you follow and searches you want alerts for. New jobs show here on every plan; instant Telegram messages are part of Pro." />
      <Section title={`Companies${follows.data ? ` (${follows.data.follows.length} of ${follows.data.max})` : ''}`}>
        {follows.data && follows.data.follows.length === 0 && (
          <EmptyState compact title="No companies followed" body="Open a job and press Follow next to the company name." action={<Link to="/jobs" className="text-sm underline underline-offset-4">Browse jobs</Link>} />
        )}
        <ul className="divide-y divide-border">
          {follows.data?.follows.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 py-3">
              <CompanyLogo name={f.company} className="size-8 shrink-0 rounded-md border border-border" />
              <button type="button" onClick={() => void openCompany(f.id, f.company)} className="min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground hover:underline cursor-pointer">{f.company}</button>
              <NewBadge row={f} />
              <PushSwitch row={f} label={`Instant alerts for ${f.company}`} onChange={(push) => void saas().followCompany(f.company, push).then(() => follows.mutate()).catch(fail('change alerts'))} />
              <IconButton label={`Unfollow ${f.company}`} onClick={() => void saas().unfollow(f.id).then(() => follows.mutate()).catch(fail('unfollow'))}><Trash2 /></IconButton>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={`Search alerts${alerts.data ? ` (${alerts.data.alerts.length} of ${alerts.data.max})` : ''}`}>
        {alerts.data && alerts.data.alerts.length === 0 && (
          <EmptyState compact title="No search alerts" body="Set filters on the Jobs page, open Filters and press Alert me." action={<Link to="/jobs" className="text-sm underline underline-offset-4">Go to jobs</Link>} />
        )}
        <ul className="divide-y divide-border">
          {alerts.data?.alerts.map((a) => {
            const name = a.name || a.params.q || a.params.nl || 'Search alert';
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                {renaming === a.id ? (
                  <input autoFocus aria-label="Alert name" maxLength={80} defaultValue={a.name ?? ''} onBlur={(e) => void rename(a.id, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }} className="h-8 min-w-0 flex-1 rounded-xs border border-border bg-transparent px-2 text-sm outline-none focus:border-foreground" />
                ) : (
                  <button type="button" onClick={() => openAlert(a.id, a.params)} className="min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground hover:underline cursor-pointer">{name}</button>
                )}
                <NewBadge row={a} />
                <PushSwitch row={a} label={`Instant alerts for ${name}`} onChange={(push) => void saas().updateSearchAlert(a.id, { push }).then(() => alerts.mutate()).catch(fail('change alerts'))} />
                <IconButton label={`Rename ${name}`} onClick={() => setRenaming(a.id)}><Pencil /></IconButton>
                <IconButton label={`Delete alert ${name}`} onClick={() => void saas().deleteSearchAlert(a.id).then(() => alerts.mutate()).catch(fail('delete the alert'))}><Trash2 /></IconButton>
              </li>
            );
          })}
        </ul>
      </Section>
    </Page>
  );
}
