import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field, Input } from '../components/ui/field';
import { PageSkeleton } from '../components/ui/skeleton';
import { useToast } from '../components/ui/toast';
import { adminCreateReferral, adminDeleteReferral, adminPatchReferral, adminReferral, adminReferrals, type AdminReferral, type AdminReferrals } from './api';
import { Err, Pill, Stat, Table, Td, errText, num, useLoad, when } from './AdminKit';

/** Owner pass links: /r/<code> on the public site grants a pass for N days. Clicks, signups (redeemed) and conversions (redeemers who later paid). */
export function AdminReferrals() {
  const { data, error, reload } = useLoad(adminReferrals);
  const toast = useToast();
  const [note, setNote] = useState('');
  const [days, setDays] = useState('14');
  const [max, setMax] = useState('');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<AdminReferral | null>(null);

  const copy = async (url: string) => {
    try { await navigator.clipboard.writeText(url); toast('Link copied', 'success'); } catch { toast(url, 'info'); }
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('create');
    setFormError(null);
    try {
      const r = await adminCreateReferral({
        note: note.trim(), days: Number(days), max_redemptions: max ? Number(max) : null,
        expires_at: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
      });
      await copy(r.url);
      setNote(''); setMax(''); setExpires('');
      reload();
    } catch (err) { setFormError(errText(err)); } finally { setBusy(null); }
  };
  const toggle = async (l: AdminReferral) => {
    setBusy(l.id);
    try { await adminPatchReferral(l.id, { active: !l.active }); reload(); } catch (err) { toast(errText(err), 'error'); } finally { setBusy(null); }
  };

  const remove = async (l: AdminReferral) => {
    setBusy(l.id);
    try { await adminDeleteReferral(l.id); setConfirmDel(null); reload(); } catch (err) { toast(errText(err), 'error'); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={create} className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
        <Field label="Note (where you will post it)"><Input required maxLength={300} placeholder="reddit r/developersIndia post" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label="Days of full access"><Input type="number" min="1" max="3650" step="1" required value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        <Field label="Max signups (optional)"><Input type="number" min="1" step="1" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
        <Field label="Expires (optional)"><Input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        <Button type="submit" variant="primary" loading={busy === 'create'}>Create link</Button>
        {formError && <div className="sm:col-span-2 lg:col-span-5"><Err>{formError}</Err></div>}
      </form>

      <Err>{error}</Err>
      {!data && !error && <PageSkeleton label="Loading links" />}
      {data && (
        <>
          <Table head={['Note', 'Link', 'Days', 'Clicks', 'Unique', 'Signups', 'Paid', 'Active', 'Created', '']}>
            {data.items.map((l) => (
              <tr key={l.id} className={l.active ? 'hover:bg-muted/50' : 'text-muted-foreground'}>
                <Td className="max-w-[18rem] truncate">{l.note}</Td>
                <Td><Button size="sm" variant="ghost" onClick={() => copy(l.url)} aria-label={`Copy link for ${l.note}`}>Copy <span className="ml-1 font-mono text-xs">{l.code}</span></Button></Td>
                <Td className="tabular-nums">{l.days}{l.plan === 'pro' ? ' (pro)' : ''}</Td>
                <Td className="tabular-nums">{num(l.clicks)}</Td><Td className="tabular-nums">{num(l.unique_clicks)}</Td>
                <Td className="tabular-nums">{num(l.redemptions)}{l.max_redemptions ? ` / ${l.max_redemptions}` : ''}</Td>
                <Td className="tabular-nums">{num(l.conversions)}</Td>
                <Td><Button size="sm" variant="ghost" loading={busy === l.id} onClick={() => toggle(l)}><Pill tone={l.active ? 'ok' : 'muted'}>{l.active ? 'on' : 'off'}</Pill></Button></Td>
                <Td>{when(l.created_at)}</Td>
                <Td><Button size="sm" variant="ghost" onClick={() => setOpen(l.id)}>Details</Button> <Button size="sm" variant="ghost" loading={busy === l.id} onClick={() => setConfirmDel(l)}>Delete</Button></Td>
              </tr>
            ))}
          </Table>
          {data.items.length === 0 && <p className="text-sm text-muted-foreground">No links yet. Create one above and paste it into a post.</p>}
        </>
      )}
      {data && <UserLinks d={data} onOpen={setOpen} />}
      {open && <Detail id={open} onClose={() => setOpen(null)} />}
      <Dialog open={!!confirmDel} onClose={() => setConfirmDel(null)} size="sm" title="Delete this link?"
        description={confirmDel ? `"${confirmDel.note}": its clicks and signup history go too (passes already granted stay).` : undefined}
        footer={<><Button variant="ghost" onClick={() => setConfirmDel(null)}>Cancel</Button><Button variant="primary" loading={!!confirmDel && busy === confirmDel.id} onClick={() => confirmDel && remove(confirmDel)}>Delete</Button></>} />
    </div>
  );
}

/** Friend invite links (every user has one), kept apart from the owner's links: totals, then the ten busiest. */
function UserLinks({ d, onOpen }: { d: AdminReferrals; onOpen: (id: string) => void }) {
  const t = d.user_totals;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Friend invites</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Links made" value={num(t.links)} /><Stat label="Clicks" value={num(t.clicks)} /><Stat label="Joined" value={num(t.redemptions)} />
        <Stat label="Credits given to inviters" value={num(t.credits_rewarded)} sub={`${num(t.rewarded)} rewards`} /><Stat label="Reward refused" value={num(t.rejected)} sub="network, throwaway, cap" />
      </div>
      {d.user_links.length > 0 && (
        <Table head={['Inviter', 'Clicks', 'Unique', 'Joined', 'Credits earned', 'Created', '']}>
          {d.user_links.slice(0, 10).map((l) => (
            <tr key={l.id}><Td>{l.owner_email ?? 'deleted user'}</Td><Td className="tabular-nums">{num(l.clicks)}</Td><Td className="tabular-nums">{num(l.unique_clicks)}</Td>
              <Td className="tabular-nums">{num(l.redemptions)}</Td><Td className="tabular-nums">{num(l.credits_earned)}</Td><Td>{when(l.created_at)}</Td>
              <Td><Button size="sm" variant="ghost" onClick={() => onOpen(l.id)}>Details</Button></Td></tr>
          ))}
        </Table>
      )}
    </section>
  );
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: d, error } = useLoad(() => adminReferral(id), [id]);
  return (
    <Dialog open onClose={onClose} size="lg" title={d?.link.note ?? 'Link'} description={d ? d.link.url : undefined}>
      <Err>{error}</Err>
      {!d && !error && <p className="text-sm text-muted-foreground" role="status">Loading…</p>}
      {d && (
        <div className="space-y-5 text-sm">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Clicks (30 d)" value={num(d.daily.reduce((a, x) => a + x.clicks, 0))} />
            <Stat label="Signups (30 d)" value={num(d.daily.reduce((a, x) => a + x.redemptions, 0))} />
            <Stat label="Redeemers" value={num(d.redeemers.length)} />
            <Stat label="Paid since" value={num(d.redeemers.filter((r) => r.paid).length)} />
          </div>
          <Chart daily={d.daily} />
          <section>
            <h3 className="mb-1.5 font-semibold">Redeemers</h3>
            <Table head={['Email', 'Redeemed', 'Paid?']}>
              {d.redeemers.map((r) => <tr key={r.email + r.redeemed_at}><Td>{r.email}</Td><Td>{when(r.redeemed_at)}</Td><Td><Pill tone={r.paid ? 'ok' : 'muted'}>{r.paid ? 'paid' : 'no'}</Pill></Td></tr>)}
            </Table>
            {d.redeemers.length === 0 && <p className="mt-1 text-muted-foreground">Nobody yet.</p>}
          </section>
        </div>
      )}
    </Dialog>
  );
}

/** Daily clicks (bars) with signups (dots) over the last 30 days. Plain SVG, no chart library. */
function Chart({ daily }: { daily: { day: string; clicks: number; redemptions: number }[] }) {
  const W = 600, H = 120, pad = 4;
  const max = Math.max(1, ...daily.map((x) => Math.max(x.clicks, x.redemptions)));
  const bw = (W - pad * 2) / Math.max(1, daily.length);
  const y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-28 w-full" role="img" aria-label={`Clicks and signups per day for the last ${daily.length} days, peak ${max}`}>
        <line x1={pad} x2={W - pad} y1={H - pad} y2={H - pad} className="stroke-border" />
        {daily.map((x, i) => (
          <g key={x.day}>
            <title>{`${x.day}: ${x.clicks} clicks, ${x.redemptions} signups`}</title>
            <rect x={pad + i * bw + 1} y={y(x.clicks)} width={Math.max(1, bw - 2)} height={H - pad - y(x.clicks)} className="fill-muted-foreground/40" />
            {x.redemptions > 0 && <circle cx={pad + i * bw + bw / 2} cy={y(x.redemptions)} r="3.5" className="fill-primary" />}
          </g>
        ))}
      </svg>
      <figcaption className="mt-1 flex items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-3 bg-muted-foreground/40" />Clicks</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block size-2 rounded-full bg-primary" />Signups</span>
        <span className="ml-auto">{daily[0]?.day} to {daily[daily.length - 1]?.day} · peak {max}</span>
      </figcaption>
    </figure>
  );
}
