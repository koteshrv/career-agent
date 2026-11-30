import { useState } from 'react';
import { Button } from '../components/ui/button';
import { confirmDialog } from '../components/ui/confirm';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import { adminNotification, adminNotifications, adminSendNotification, type NoteKind } from './api';
import { Err, Pill, Table, Td, Time, errText, useLoad, when } from './AdminKit';

const KINDS: [NoteKind, string][] = [['platform', 'Platform'], ['suggestion', 'Suggestion'], ['alert', 'Alert']];
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

/** One broadcast: who viewed it and who clicked it, with timestamps. */
function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad(() => adminNotification(id), [id]);
  if (!data) return error ? <Err>{error}</Err> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  const { broadcast: b, viewers, clickers, limit } = data;
  const who = (title: string, rows: typeof viewers) => (
    <div className="min-w-0 space-y-2">
      <h4 className="text-sm font-medium">{title} ({rows.length}{rows.length >= limit ? '+' : ''})</h4>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">Nobody yet.</p> : (
        <Table head={['User', 'When']}>{rows.map((r) => <tr key={r.user_id}><Td>{r.email}</Td><Td><Time at={r.at} /></Td></tr>)}</Table>
      )}
    </div>
  );
  return (
    <div className="space-y-4 rounded-md border border-border p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{b.title}</p>
          {b.body && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{b.body}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {when(b.created_at)} by {b.created_by ?? 'unknown'} · {b.audience?.active_days ? `signed in within ${b.audience.active_days} days` : 'everyone'}{b.link ? ` · ${b.link}` : ''}
          </p>
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">{b.delivered} delivered · {b.viewed} viewed ({pct(b.viewed, b.delivered)}) · {b.clicked} clicked ({pct(b.clicked, b.delivered)})</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">{who('Viewed', viewers)}{who('Clicked', clickers)}</div>
    </div>
  );
}

/** Broadcast an in-app notification to every user (or recent ones) and see how it landed. */
export function AdminNotifications() {
  const toast = useToast();
  const list = useLoad(adminNotifications);
  const [kind, setKind] = useState<NoteKind>('platform');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [days, setDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = days.trim() ? Number(days) : undefined;
    if (n !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 365)) { setError('Days must be a whole number from 1 to 365.'); return; }
    if (!await confirmDialog(n ? `Send to everyone who signed in within ${n} days?` : 'Send to every user?', 'Send')) return;
    setBusy(true); setError(null);
    try {
      const r = await adminSendNotification({ kind, title: title.trim(), body: body.trim() || undefined, link: link.trim() || undefined, active_days: n });
      toast(`Delivered to ${r.delivered} user${r.delivered === 1 ? '' : 's'}`, 'success');
      setTitle(''); setBody(''); setLink(''); setDays('');
      await list.reload();
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={send} className="max-w-xl space-y-3">
        <Err>{error}</Err>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as NoteKind)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Signed in within (days)"><Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="Everyone" /></Field>
        </div>
        <Field label={`Title (${title.length}/120)`}><Input required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={`Body (${body.length}/600)`}><Textarea rows={3} maxLength={600} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <Field label="Link (optional: a path like /matches, or https)"><Input maxLength={300} value={link} onChange={(e) => setLink(e.target.value)} /></Field>
        <Button type="submit" disabled={busy || !title.trim()}>{busy ? 'Sending…' : 'Send'}</Button>
      </form>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Sent</h3>
        <Err>{list.error}</Err>
        {list.data && (list.data.broadcasts.length === 0 ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p> : (
          <Table head={['Sent', 'Kind', 'Title', 'Delivered', 'Viewed', 'Clicked', '']}>
            {list.data.broadcasts.map((b) => (
              <tr key={b.id} className={open === b.id ? 'bg-muted/50' : ''}>
                <Td><Time at={b.created_at} /></Td><Td><Pill>{b.kind}</Pill></Td><Td className="max-w-xs truncate">{b.title}</Td>
                <Td className="tabular-nums">{b.delivered}</Td><Td className="tabular-nums">{b.viewed} <span className="text-muted-foreground">{pct(b.viewed, b.delivered)}</span></Td>
                <Td className="tabular-nums">{b.clicked} <span className="text-muted-foreground">{pct(b.clicked, b.delivered)}</span></Td>
                <Td><button type="button" className="underline underline-offset-4" onClick={() => setOpen(open === b.id ? null : b.id)}>{open === b.id ? 'Hide' : 'Who'}</button></Td>
              </tr>
            ))}
          </Table>
        ))}
        {open && <Detail id={open} onClose={() => setOpen(null)} />}
      </section>
    </div>
  );
}
