import { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Input, Select } from '../components/ui/field';
import { adminCsvUrl, adminUsers, type AdminUserRow } from './api';
import { Err, Pill, Table, Td, errText, when } from './AdminKit';

export function AdminUsers() {
  const [params, setParams] = useSearchParams();
  // The search and plan filter live in the URL, so Back from a user's page restores them.
  const term = params.get('q') ?? '';
  const plan = params.get('plan') ?? '';
  const [q, setQ] = useState(term);
  const setFilter = (k: 'q' | 'plan', v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  if (params.get('open')) return <Navigate to={`/users/${params.get('open')}`} replace />; // links from before the user page
  return (
    <>
      <form className="mb-3 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); setFilter('q', q.trim().toLowerCase()); }}>
        <Input type="search" aria-label="Search users by part of an email" placeholder="Email contains…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Plan" className="w-32" value={plan} onChange={(e) => setFilter('plan', e.target.value)}>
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
            <Td><Link to={`/users/${u.id}`} className="text-sm underline underline-offset-4">Open</Link></Td>
          </tr>
        ))}
      </Table>
      {!busy && !error && rows.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No users match.</p>}
      {more && <Button className="mt-3" size="sm" loading={busy} onClick={() => load(rows[rows.length - 1].created_at)}>Load more</Button>}
    </>
  );
}
