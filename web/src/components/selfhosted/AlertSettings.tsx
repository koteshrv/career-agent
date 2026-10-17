/**
 * Selfhosted: where matches get announced and how often the scan runs (GET/PUT /api/settings).
 * SaaS builds never render this.
 */
import { useEffect, useState } from 'react';
import { Check, Send } from 'lucide-react';
import { changedFields, get, post, put } from '../../lib/selfhosted/client';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { Section } from '../ui/page';
import { Skeleton } from '../ui/skeleton';
import { useToast } from '../ui/toast';

export interface AlertFields {
  telegram_bot_token?: string | null;
  telegram_chat_id?: string | null;
  telegram_alerts_enabled?: boolean | null;
  cron_schedule?: string | null;
  alert_min_score?: number | null;
  max_eval_per_run?: number | null;
  career_agent_cloud_token?: string | null;
  [key: string]: unknown;
}

const SCHEDULES = [
  ['0 */6 * * *', 'Every 6 hours'],
  ['0 */12 * * *', 'Every 12 hours'],
  ['0 9 * * *', 'Daily, 09:00'],
] as const;

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Saves what changed, then asks the backend to message the chat with the saved token. */
async function sendTelegramTest(patch: Partial<AlertFields>): Promise<void> {
  if (Object.keys(patch).length) await put('/api/settings', patch);
  await post('/api/settings/test-telegram');
}

/** Bot token and chat id with a "Send test" button; the wizard's optional step uses it too. */
export function TelegramFields({ s, set, loaded, onSaved }: {
  s: AlertFields;
  set: (patch: Partial<AlertFields>) => void;
  loaded: AlertFields;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    try {
      await sendTelegramTest(changedFields(loaded, s));
      onSaved();
      toast('Test message sent. Check Telegram.', 'success');
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Telegram bot token" hint="From @BotFather. Shown masked once saved; replace the whole value to change it.">
        <Input type="password" autoComplete="off" className="font-mono text-sm" value={s.telegram_bot_token ?? ''} onChange={(e) => set({ telegram_bot_token: e.target.value })} placeholder="123456:ABC..." />
      </Field>
      <Field label="Chat id" hint="Message your bot, then read it from api.telegram.org/bot<token>/getUpdates.">
        <Input className="font-mono text-sm" value={s.telegram_chat_id ?? ''} onChange={(e) => set({ telegram_chat_id: e.target.value })} placeholder="123456789" />
      </Field>
      <div className="sm:col-span-2">
        <Button onClick={test} disabled={testing || !s.telegram_bot_token || !s.telegram_chat_id}>
          <Send />
          {testing ? 'Sending' : 'Send test'}
        </Button>
      </div>
    </div>
  );
}

export function AlertSettings() {
  const toast = useToast();
  const [s, setS] = useState<AlertFields | null>(null);
  const [loaded, setLoaded] = useState<AlertFields>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [custom, setCustom] = useState(false);

  const accept = (v: AlertFields) => {
    setS(v);
    setLoaded(v);
    setCustom(!SCHEDULES.some(([cron]) => cron === v.cron_schedule));
  };
  const reload = () => get<AlertFields>('/api/settings').then(accept);
  useEffect(() => {
    get<AlertFields>('/api/settings').then(accept).catch((e) => setError(say(e)));
  }, []);

  const set = (patch: Partial<AlertFields>) => setS((prev) => (prev ? { ...prev, ...patch } : prev));

  const save = async () => {
    if (!s) return;
    setSaving(true);
    try {
      accept(await put<AlertFields>('/api/settings', changedFields(loaded, s)));
      toast('Alerts and schedule saved', 'success');
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const num = (v: string) => (v === '' ? null : Math.max(0, parseInt(v, 10) || 0));

  return (
    <Section
      id="alerts"
      title="Alerts and schedule"
      description="The backend scans on this schedule, scores new postings with your AI, and messages you on Telegram when one clears the alert threshold."
      panel
      actions={
        s && (
          <Button variant="primary" onClick={save} disabled={saving}>
            <Check />
            {saving ? 'Saving' : 'Save'}
          </Button>
        )
      }
    >
      {error ? (
        <p className="text-sm text-destructive">Could not load settings from the local backend: {error}</p>
      ) : !s ? (
        <div className="space-y-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : (
        <div className="space-y-5">
          <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
            <input type="checkbox" checked={s.telegram_alerts_enabled ?? true} onChange={(e) => set({ telegram_alerts_enabled: e.target.checked })} className="mt-0.5 size-4 accent-primary" />
            <span>
              <span className="block text-base font-medium text-foreground">Telegram alerts</span>
              <span className="block text-sm text-muted-foreground">One message per posting that scores at or above the threshold.</span>
            </span>
          </label>

          <TelegramFields s={s} set={set} loaded={loaded} onSaved={() => void reload()} />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Alert threshold" hint="0 to 100. Default 75.">
              <Input type="number" inputMode="numeric" min={0} max={100} value={s.alert_min_score ?? ''} onChange={(e) => set({ alert_min_score: num(e.target.value) })} placeholder="75" />
            </Field>
            <Field label="Max jobs scored per run" hint="Caps AI calls per scan. Default 200.">
              <Input type="number" inputMode="numeric" min={0} value={s.max_eval_per_run ?? ''} onChange={(e) => set({ max_eval_per_run: num(e.target.value) })} placeholder="200" />
            </Field>
            <Field label="Scan schedule">
              <Select
                value={custom ? 'custom' : s.cron_schedule ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  setCustom(v === 'custom');
                  if (v !== 'custom') set({ cron_schedule: v });
                }}
              >
                {SCHEDULES.map(([cron, label]) => (
                  <option key={cron} value={cron}>{label}</option>
                ))}
                <option value="custom">Custom cron</option>
              </Select>
            </Field>
            {custom && (
              <Field label="Cron expression" hint="Five fields, server time: minute hour day month weekday.">
                <Input className="font-mono text-sm" value={s.cron_schedule ?? ''} onChange={(e) => set({ cron_schedule: e.target.value })} placeholder="0 */12 * * *" />
              </Field>
            )}
          </div>

          <Field label="Hosted index token (optional)" hint="Lets this instance read the hosted job index. Create one on careeragent.fyi under Account, Self-host connection.">
            <Input type="password" autoComplete="off" className="font-mono text-sm" value={s.career_agent_cloud_token ?? ''} onChange={(e) => set({ career_agent_cloud_token: e.target.value })} />
          </Field>
        </div>
      )}
    </Section>
  );
}
