import { useState } from 'react';
import { Button } from '../components/ui/button';
import { confirmDialog } from '../components/ui/confirm';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import { adminBroadcastPreview, adminBroadcastTestEmail, adminNotification, adminNotifications, adminSendNotification, type NoteKind } from './api';
import { Err, Pill, Table, Td, Time, errText, useLoad, when } from './AdminKit';

const KINDS: [NoteKind, string][] = [['platform', 'Platform'], ['suggestion', 'Suggestion'], ['alert', 'Alert']];
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

/** One broadcast: who viewed it and who clicked it, with timestamps. */
function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad(() => adminNotification(id), [id]);
  if (!data) return error ? <Err>{error}</Err> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  const { broadcast: b, viewers, clickers, email_openers, email_clickers, limit } = data;
  const m = b.email_stats;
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
          {m && <p className="mt-1 text-xs tabular-nums text-muted-foreground">Email: {m.emailed} sent · {m.opened} opened ({pct(m.opened, m.emailed)}) · {m.clicked} clicked ({pct(m.clicked, m.emailed)}){m.pending > 0 ? ` · ${m.pending} still queued` : ''}{m.failed > 0 ? ` · ${m.failed} failed` : ''}</p>}
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">{who('Viewed', viewers)}{who('Clicked', clickers)}</div>
      {m && <div className="grid gap-4 md:grid-cols-2">{who('Opened the email', email_openers)}{who('Clicked in the email', email_clickers)}</div>}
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
  const [email, setEmail] = useState(false);
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const n = days.trim() ? Number(days) : undefined;
  const daysOk = n === undefined || (Number.isInteger(n) && n >= 1 && n <= 365);
  // The compose form's audience counts: everyone, and everyone who would also be mailed (no opt-outs, deleted or unverified).
  const preview = useLoad(() => adminBroadcastPreview(daysOk ? n : undefined), [daysOk ? n : undefined]);
  const mailable = preview.data?.email_recipients;
  const draft = { title: title.trim(), body: body.trim() || undefined, link: link.trim() || undefined };

  const testEmail = async () => {
    setBusy(true); setError(null);
    try { toast(`Test email sent to ${(await adminBroadcastTestEmail(draft)).sent_to}`, 'success'); } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!daysOk) { setError('Days must be a whole number from 1 to 365.'); return; }
    const who = n ? `everyone who signed in within ${n} days` : 'every user';
    const ok = email
      ? await confirmDialog(`Send to ${who} in the app, and ALSO EMAIL it to ${mailable ?? 'all of their'} ${mailable === 1 ? 'person' : 'people'} (opt-outs skipped)? Emails cannot be recalled.`, `Send and email ${mailable ?? ''}`.trim())
      : await confirmDialog(`Send to ${who}?`, 'Send');
    if (!ok) return;
    setBusy(true); setError(null);
    try {
      const r = await adminSendNotification({ kind, ...draft, active_days: n, email, push });
      toast(`Delivered to ${r.delivered} user${r.delivered === 1 ? '' : 's'}${r.push ? '; sending device push' : ''}${r.email ? `; emailing ${r.email_queued}, sent in batches within the daily limit` : ''}`, 'success');
      setTitle(''); setBody(''); setLink(''); setDays(''); setEmail(false); setPush(true);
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
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--accent)]" checked={push && preview.data?.push_configured !== false} disabled={preview.data?.push_configured === false} onChange={(e) => setPush(e.target.checked)} />
          <span>Also send device push notification ({preview.data?.push_recipients ?? '…'} subscribed users)
            <span className="block text-xs text-muted-foreground">{preview.data?.push_configured === false ? 'Web push is not configured on the API (VAPID keys).' : 'Delivers an OS notification to users who enabled browser or PWA notifications.'}</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--accent)]" checked={email} disabled={preview.data?.email_configured === false} onChange={(e) => setEmail(e.target.checked)} />
          <span>Also send as email ({mailable === undefined ? '…' : mailable} recipients after opt-outs)
            <span className="block text-xs text-muted-foreground">{preview.data?.email_configured === false ? 'Email is not configured on the API (BREVO_API_KEY).' : 'Subject is the title; the link is the button. Sent in the background, up to 250 a day; the rest follows the next day.'}</span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !title.trim()}>{busy ? 'Sending…' : email ? 'Send and email' : 'Send'}</Button>
          {email && <Button type="button" variant="ghost" disabled={busy || !title.trim()} onClick={testEmail}>Send me a test email</Button>}
        </div>
      </form>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Sent</h3>
        <Err>{list.error}</Err>
        {list.data && (list.data.broadcasts.length === 0 ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p> : (
          <Table head={['Sent', 'Kind', 'Title', 'Delivered', 'Viewed', 'Clicked', 'Emailed', 'Email opened', 'Email clicked', '']}>
            {list.data.broadcasts.map((b) => (
              <tr key={b.id} className={open === b.id ? 'bg-muted/50' : ''}>
                <Td><Time at={b.created_at} /></Td><Td><Pill>{b.kind}</Pill></Td><Td className="max-w-xs truncate">{b.title}</Td>
                <Td className="tabular-nums">{b.delivered}</Td><Td className="tabular-nums">{b.viewed} <span className="text-muted-foreground">{pct(b.viewed, b.delivered)}</span></Td>
                <Td className="tabular-nums">{b.clicked} <span className="text-muted-foreground">{pct(b.clicked, b.delivered)}</span></Td>
                {(['emailed', 'opened', 'clicked'] as const).map((k) => (
                  <Td key={k} className="tabular-nums">{b.email_stats
                    ? <>{b.email_stats[k]} {k !== 'emailed' && <span className="text-muted-foreground">{pct(b.email_stats[k], b.email_stats.emailed)}</span>}{k === 'emailed' && b.email_stats.pending > 0 && <span className="text-muted-foreground">+{b.email_stats.pending} queued</span>}</>
                    : <span className="text-muted-foreground">–</span>}</Td>
                ))}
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
