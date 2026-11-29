import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { confirmDialog } from '../components/ui/confirm';
import { Field, Input, Select } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import { adminEmail, adminEmailPreview, adminEmailRotateWebhook, adminEmailRun, adminEmailTest, adminSaveEmail, type AdminEmail as Data, type EmailSettings } from './api';
import { Err, Pill, Table, Td, errText, when } from './AdminKit';

const NUM: [keyof EmailSettings, string, string][] = [
  ['first_after_days', 'First email after (days inactive)', '1-30'],
  ['second_after_days', 'Second email after (days inactive)', 'Must exceed the first'],
  ['min_gap_days', 'Minimum days between emails', 'Per user'],
  ['expiry_days', 'Pass-ending reminder (days before)', 'One email per pass'],
  ['send_hour_ist', 'Send hour (IST, 0-23)', 'The hourly timer sends only in this hour'],
  ['daily_cap', 'Daily cap (win-back emails / 24 h)', 'Brevo free is 300 a day, shared with welcome mail'],
];
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

/** Welcome + win-back email: schedule, preview/run/test, and per-campaign results (sent, clicked, came back within 7 days). */
export function AdminEmail() {
  const toast = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [s, setS] = useState<EmailSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const load = () => adminEmail().then((d) => { setData(d); setS(d.settings); }, (e) => setError(errText(e)));
  useEffect(() => { void load(); }, []);
  if (!data || !s) return error ? <Err>{error}</Err> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>;

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setError(null);
    try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };
  const save = (e: React.FormEvent) => { e.preventDefault(); void act('save', async () => { setS(await adminSaveEmail(s)); toast('Email settings saved', 'success'); await load(); }); };
  const set = <K extends keyof EmailSettings>(k: K, v: EmailSettings[K]) => setS({ ...s, [k]: v });
  const on = (k: 'welcome_enabled' | 'pass_enabled' | 'expiry_enabled' | 'winback_enabled' | 'winback_dry_run') => (
    <Select value={s[k] ? 'on' : 'off'} onChange={(e) => set(k, e.target.value === 'on')}><option value="on">On</option><option value="off">Off</option></Select>
  );

  return (
    <div className="space-y-6">
      <Err>{error}</Err>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Pill tone={data.configured ? 'ok' : 'bad'}>{data.configured ? 'Brevo key set' : 'BREVO_API_KEY missing'}</Pill>
        <Pill tone={s.winback_enabled ? (s.winback_dry_run ? 'warn' : 'ok') : 'muted'}>{s.winback_enabled ? (s.winback_dry_run ? 'win-back: dry run' : 'win-back: sending') : 'win-back: off'}</Pill>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <form onSubmit={save} className="space-y-3">
          <Field label="Welcome email after first sign-in">{on('welcome_enabled')}</Field>
          <Field label="Pass-active email" hint="Sent when a Pro or Plus pass starts (invite, admin grant or payment). It is always its own email.">{on('pass_enabled')}</Field>
          <Field label="Pass-ending reminder">{on('expiry_enabled')}</Field>
          <Field label="Win-back emails" hint="When off, the hourly timer does nothing.">{on('winback_enabled')}</Field>
          <Field label="Dry run" hint="On: the timer only counts who it would email. Turn off to really send.">{on('winback_dry_run')}</Field>
          {NUM.map(([k, label, hint]) => (
            <Field key={k} label={label} hint={hint}>
              <Input type="number" required value={s[k] as number} onChange={(e) => set(k, Number(e.target.value) as never)} />
            </Field>
          ))}
          <Button type="submit" variant="primary" loading={busy === 'save'}>Save settings</Button>
        </form>

        <div className="space-y-4">
          <section className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">Try it</h2>
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === 'preview'} onClick={() => act('preview', async () => {
                const r = await adminEmailPreview();
                setPreview(r.status ?? `Would send ${r.would_send} now (room today: ${r.room}). ${(r.sample ?? []).map((x) => `${x.to} #${x.stage}`).join(', ')}`);
              })}>Preview recipients</Button>
              {['welcome', 'pass', 'expiry', 'winback', 'winback_plain'].map((k) => (
                <Button key={k} loading={busy === k} onClick={() => act(k, async () => { const r = await adminEmailTest(k); toast(`Test sent to ${r.sent_to}`, 'success'); })}>
                  Send me: {k === 'winback_plain' ? 'win-back (no matches)' : k}
                </Button>
              ))}
              <Button variant="danger" loading={busy === 'run'} onClick={async () => {
                if (!await confirmDialog('Send one real batch of win-back emails now (within the daily cap)?', 'Send')) return;
                void act('run', async () => { const r = await adminEmailRun(); toast(r.status ?? `Sent ${r.sent}, failed ${r.failed}`, 'success'); await load(); });
              }}>Run now (real)</Button>
            </div>
            {preview && <p className="text-sm text-foreground">{preview}</p>}
          </section>
          <section className="space-y-1">
            <h2 className="text-sm font-medium text-muted-foreground">Brevo webhook</h2>
            <p className="text-xs text-muted-foreground">Brevo → Transactional → Settings → Webhooks: paste this URL, tick: opened, click, hard bounce, spam, blocked, unsubscribed. It also stops mail to bounced or complaining users.</p>
            <code className="block break-all rounded-xs bg-muted px-2 py-1 text-xs">{data.webhook_url}</code>
            <div className="flex gap-2 pt-1">
              <Button onClick={() => { void navigator.clipboard.writeText(data.webhook_url).then(() => toast('Webhook URL copied', 'success'), () => toast('Could not copy', 'error')); }}>Copy</Button>
              <Button variant="danger" loading={busy === 'rotate'} onClick={async () => {
                if (!await confirmDialog('Rotate the webhook URL? The current one stops working at once; paste the new one into Brevo.', 'Rotate')) return;
                void act('rotate', async () => { await adminEmailRotateWebhook(); toast('Rotated: paste the new URL into Brevo', 'success'); await load(); });
              }}>Rotate</Button>
            </div>
          </section>
        </div>
      </div>

      <section>
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">Results, last 90 days</h2>
        <Table head={['Campaign', 'Sent', 'Opened*', 'Clicked', 'Came back ≤7d', 'Bounced / out', 'Last sent']}>
          {data.stats.length === 0 && <tr><Td>No emails sent yet.</Td></tr>}
          {data.stats.map((c) => (
            <tr key={c.campaign} className="border-t border-border">
              <Td>{c.campaign}</Td><Td>{c.sent}</Td><Td>{c.opened} ({pct(c.opened, c.sent)})</Td><Td>{c.clicked} ({pct(c.clicked, c.sent)})</Td>
              <Td>{c.returned} ({pct(c.returned, c.sent)})</Td><Td>{c.bounced_or_out}</Td><Td>{c.last_sent ? when(c.last_sent) : '–'}</Td>
            </tr>
          ))}
        </Table>
        <p className="mt-1 text-xs text-muted-foreground">*Opens are unreliable (mail apps preload images). Clicks and "came back" (any visit after the send) are the real signals; welcome mail goes to everyone who signs in, so its "came back" is not a win-back number.</p>
      </section>
    </div>
  );
}
