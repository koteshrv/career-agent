import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, Input, Select } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import {
  adminCsvUrl, adminDeleteUser, adminGrantCredits, adminGrantPass, adminRevokePass, adminUser, adminUsers, type AdminUserDetail, type AdminUserRow,
} from './api';
import { Activity } from './AdminActivity';
import { Err, Pill, Table, Td, errText, useLoad, when } from './AdminKit';

export function AdminUsers() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [plan, setPlan] = useState('');
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<string | null>(params.get('open'));
  useEffect(() => { if (params.has('open')) setParams({}, { replace: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const load = async (before?: string) => {
    setBusy(true);
    setError(null);
    try {
      const { items } = await adminUsers(term, before, plan);
      setRows((cur) => (before ? [...cur, ...items] : items));
      setMore(items.length >= 30);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [term, plan]);

  return (
    <>
      <form className="mb-3 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim().toLowerCase()); }}>
        <Input type="search" aria-label="Search users by part of an email" placeholder="Email contains…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Plan" className="w-32" value={plan} onChange={(e) => setPlan(e.target.value)}>
          <option value="">Any plan</option><option value="free">Free</option><option value="basic">Pro (149 pass)</option><option value="pro">Pro</option>
        </Select>
        <Button type="submit" variant="primary" loading={busy && rows.length === 0}>Search</Button>
      </form>
      <p className="mb-2 text-sm"><a href={adminCsvUrl('users')} className="underline underline-offset-4" download>Export users as CSV</a></p>
      <Err>{error}</Err>
      <Table head={['Email', 'Plan', 'Name', 'Joined', 'Sign-in', '']}>
        {rows.map((u) => (
          <tr key={u.id} className="hover:bg-muted/50">
            <Td>{u.email}</Td><Td><Pill tone={u.plan && u.plan !== 'free' ? 'ok' : 'muted'}>{u.plan ?? '-'}</Pill></Td><Td>{u.name ?? '-'}</Td><Td>{when(u.created_at)}</Td>
            <Td>{u.sign_in_method ?? '-'}</Td>
            <Td><Button size="sm" variant="ghost" onClick={() => setOpen(u.id)}>Open</Button></Td>
          </tr>
        ))}
      </Table>
      {!busy && !error && rows.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No users match.</p>}
      {more && <Button className="mt-3" size="sm" loading={busy} onClick={() => load(rows[rows.length - 1].created_at)}>Load more</Button>}
      {open && <UserDialog id={open} onClose={() => setOpen(null)} onDeleted={() => { setOpen(null); void load(); }} />}
    </>
  );
}

function UserDialog({ id, onClose, onDeleted }: { id: string; onClose: () => void; onDeleted: () => void }) {
  const { data: d, error, reload } = useLoad(() => adminUser(id), [id]);
  return (
    <Dialog open onClose={onClose} size="lg" title={d?.user.email ?? 'User'} description={d ? `${d.user.id}${d.user.is_admin ? ' · admin' : ''}` : undefined}>
      <Err>{error}</Err>
      {!d && !error && <p className="text-sm text-muted-foreground" role="status">Loading…</p>}
      {d && <Detail d={d} reload={reload} onDeleted={onDeleted} />}
    </Dialog>
  );
}

function Detail({ d, reload, onDeleted }: { d: AdminUserDetail; reload: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const { user, subscription: sub, usage } = d;
  const [amount, setAmount] = useState('10');
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState<'basic' | 'pro'>('pro');
  const [days, setDays] = useState('30');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    setError(null);
    try { await fn(); toast(done, 'success'); reload(); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-5 text-sm">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
        {([
          ['Plan', <Pill key="p" tone={sub.plan === 'free' ? 'muted' : 'ok'}>{sub.plan}</Pill>],
          ['Pass', sub.plan === 'free' ? '-' : `${sub.provider ?? ''} until ${when(sub.currentPeriodEnd)}`],
          ['Credits', usage.credits ? `${usage.credits.used} / ${usage.credits.limit} (+${usage.credits.bonus} bonus)` : '-'],
          ['Resumes', d.resumes],
          ['Joined', when(user.created_at)],
          ['Last sign-in', when(d.last_sign_in)],
          ['Last seen', when(d.last_seen)],
          ['Profile', d.profile.exists ? `saved ${when(d.profile.updated_at)}` : 'none'],
          ['Verified', user.email_verified ? 'yes' : 'no'],
        ] as [string, React.ReactNode][]).map(([k, v]) => (
          <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words text-foreground">{v}</dd></div>
        ))}
      </dl>

      <Err>{error}</Err>

      <section className="grid gap-4 sm:grid-cols-2">
        <form className="space-y-2 rounded-md border border-border p-3" onSubmit={(e) => {
          e.preventDefault();
          void act('credits', () => adminGrantCredits(user.id, Number(amount), reason), `Granted ${amount} credits`);
        }}>
          <h3 className="font-semibold">Grant credits</h3>
          <Field label="Credits (multiples of 0.25)"><Input type="number" min="0.25" step="0.25" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason"><Input required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button type="submit" size="sm" variant="primary" loading={busy === 'credits'}>Grant</Button>
        </form>
        <form className="space-y-2 rounded-md border border-border p-3" onSubmit={(e) => {
          e.preventDefault();
          void act('pass', () => adminGrantPass(user.id, plan, Number(days)), `Granted ${days} days of ${plan}`);
        }}>
          <h3 className="font-semibold">Grant or extend a pass</h3>
          <Field label="Plan"><Select value={plan} onChange={(e) => setPlan(e.target.value as 'basic' | 'pro')}><option value="pro">Pro</option><option value="basic">Pro (149 pass)</option></Select></Field>
          <Field label="Days"><Input type="number" min="1" max="3650" step="1" required value={days} onChange={(e) => setDays(e.target.value)} /></Field>
          <Button type="submit" size="sm" variant="primary" loading={busy === 'pass'}>Grant pass</Button>
        </form>
      </section>

      {(d.admin_passes?.length ?? 0) > 0 && (
        <section>
          <h3 className="mb-1.5 font-semibold">Granted passes</h3>
          <Table head={['Plan', 'Ends', '']}>
            {d.admin_passes!.map((p) => (
              <tr key={p.id}>
                <Td>{p.plan}</Td><Td>{when(p.current_period_end)}</Td>
                <Td><Button size="sm" variant="danger" loading={busy === p.id} onClick={() => { if (window.confirm(`End this ${p.plan} pass now?`)) void act(p.id, () => adminRevokePass(user.id, p.id), 'Pass ended'); }}>Revoke</Button></Td>
              </tr>
            ))}
          </Table>
        </section>
      )}

      <Activity userId={user.id} />

      <section>
        <h3 className="mb-1.5 font-semibold">Recent AI requests</h3>
        <Table head={['When', 'Feature', 'Model', 'Credits', 'Status']}>
          {d.recent_ai_requests.map((r, i) => (
            <tr key={i}><Td>{when(r.created_at)}</Td><Td>{r.feature}</Td><Td>{r.model ?? '-'}</Td><Td className="tabular-nums">{r.credits}</Td><Td>{r.status}</Td></tr>
          ))}
        </Table>
        {d.recent_ai_requests.length === 0 && <p className="mt-1 text-muted-foreground">None.</p>}
      </section>

      <section>
        <h3 className="mb-1.5 font-semibold">Invoices</h3>
        <Table head={['Date', 'Provider', 'Amount', 'Status']}>
          {d.invoices.map((i) => <tr key={i.id}><Td>{when(i.issued_at)}</Td><Td>{i.provider}</Td><Td className="tabular-nums">{i.currency} {i.amount}</Td><Td>{i.status}</Td></tr>)}
        </Table>
        {d.invoices.length === 0 && <p className="mt-1 text-muted-foreground">None.</p>}
      </section>

      <section className="rounded-md border border-destructive/40 p-3">
        <h3 className="font-semibold text-destructive">Delete account</h3>
        <p className="mt-1 text-muted-foreground">Cancels subscriptions and ends access now; data is erased after the grace period. Type <span className="font-mono text-foreground">{user.email}</span> to confirm.</p>
        {user.is_admin ? <p className="mt-2 text-muted-foreground">An admin account cannot be deleted here.</p> : (
          <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => {
            e.preventDefault();
            void act('delete', async () => { await adminDeleteUser(user.id, confirm); onDeleted(); }, 'Account deleted');
          }}>
            <Input aria-label="Type the email to confirm" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <Button type="submit" variant="danger" disabled={confirm.trim().toLowerCase() !== user.email} loading={busy === 'delete'}>Delete</Button>
          </form>
        )}
      </section>
    </div>
  );
}
