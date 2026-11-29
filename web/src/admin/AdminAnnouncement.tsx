import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { confirmDialog } from '../components/ui/confirm';
import { Field, Input, Select } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import { adminAnnouncement, adminClearAnnouncement, adminSetAnnouncement } from './api';
import { Err, Pill, errText, when } from './AdminKit';

// <input type="datetime-local"> works in local time with no zone: convert at the edges.
const toLocal = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const toIso = (v: string) => (v ? new Date(v).toISOString() : null);

/** The site-wide banner: one message, optional link and window. Preview matches the public component. */
export function AdminAnnouncement({ onChange }: { onChange: () => void }) {
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [severity, setSeverity] = useState<'info' | 'warning'>('info');
  const [href, setHref] = useState('');
  const [label, setLabel] = useState('');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [active, setActive] = useState(true);
  const [live, setLive] = useState(false);
  const [meta, setMeta] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const apply = (a: Awaited<ReturnType<typeof adminAnnouncement>>) => {
    const x = a.announcement;
    setLive(a.live);
    setMeta(x ? `Last set ${when(x.updated_at)} by ${x.updated_by ?? 'unknown'}` : null);
    if (x) { setText(x.text); setSeverity(x.severity); setHref(x.link_href ?? ''); setLabel(x.link_label ?? ''); setStarts(toLocal(x.starts_at)); setEnds(toLocal(x.ends_at)); setActive(x.active); }
  };
  useEffect(() => { adminAnnouncement().then((a) => { apply(a); setLoaded(true); }, (e) => { setError(errText(e)); setLoaded(true); }); }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save'); setError(null);
    try {
      await adminSetAnnouncement({ text, severity, link_href: href.trim() || null, link_label: label.trim() || null, starts_at: toIso(starts), ends_at: toIso(ends), active });
      apply(await adminAnnouncement());
      onChange();
      toast('Banner saved. Visitors see it within 30 seconds.', 'success');
    } catch (err) { setError(errText(err)); } finally { setBusy(null); }
  };
  const clear = async () => {
    if (!await confirmDialog('Remove the banner for everyone?', 'Remove')) return;
    setBusy('clear'); setError(null);
    try {
      await adminClearAnnouncement();
      setText(''); setHref(''); setLabel(''); setStarts(''); setEnds(''); setActive(true); setSeverity('info'); setLive(false); setMeta(null);
      onChange(); toast('Banner removed', 'success');
    } catch (err) { setError(errText(err)); } finally { setBusy(null); }
  };
  if (!loaded) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <form onSubmit={save} className="space-y-3">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Status</span>
          <Pill tone={live ? 'ok' : 'muted'}>{live ? 'live now' : meta ? (active ? 'scheduled or expired' : 'off') : 'none set'}</Pill>
        </div>
        <Err>{error}</Err>
        <Field label={`Text (${text.length}/200)`}><Input required maxLength={200} value={text} onChange={(e) => setText(e.target.value)} placeholder="Short notice shown to every visitor" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Severity"><Select value={severity} onChange={(e) => setSeverity(e.target.value as 'info' | 'warning')}><option value="info">Info</option><option value="warning">Warning</option></Select></Field>
          <Field label="Active"><Select value={active ? 'on' : 'off'} onChange={(e) => setActive(e.target.value === 'on')}><option value="on">On</option><option value="off">Off</option></Select></Field>
        </div>
        <div className="grid grid-cols-[1fr_9rem] gap-3">
          <Field label="Link (optional)" hint="A path like /pricing or an https:// URL."><Input value={href} onChange={(e) => setHref(e.target.value)} placeholder="/status" /></Field>
          <Field label="Link label"><Input maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Learn more" disabled={!href.trim()} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts (optional)"><Input type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
          <Field label="Ends (optional)"><Input type="datetime-local" value={ends} min={starts || undefined} onChange={(e) => setEnds(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="submit" variant="primary" loading={busy === 'save'}>Save banner</Button>
          {meta && <Button variant="danger" loading={busy === 'clear'} onClick={clear}>Remove</Button>}
        </div>
        {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
      </form>

      <section aria-label="Preview">
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">Preview</h2>
        <div className="overflow-hidden rounded-md border border-border">
          {text.trim() ? (
            <div className="flex items-center gap-2 border-b border-border bg-muted px-4 py-1.5 text-sm text-foreground">
              <span aria-hidden className={severity === 'warning' ? 'size-2 shrink-0 bg-foreground' : 'size-2 shrink-0 rounded-full border border-foreground'} />
              <p className="min-w-0 flex-1 break-words">{text} {href.trim() && <span className="font-medium underline underline-offset-4">{label.trim() || 'Learn more'}</span>}</p>
              <span aria-hidden className="px-2 text-muted-foreground">×</span>
            </div>
          ) : <p className="px-4 py-3 text-sm text-muted-foreground">Type a message to preview it.</p>}
          <div className="space-y-2 p-4" aria-hidden>
            <div className="h-3 w-24 rounded-xs bg-muted" /><div className="h-3 w-3/5 rounded-xs bg-muted" /><div className="h-3 w-2/5 rounded-xs bg-muted" />
          </div>
        </div>
      </section>
    </div>
  );
}
