import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, ExternalLink, Eye, EyeOff } from 'lucide-react';
import { ExtensionSettings, Connection, Byok, Provider } from '../types';
import { saveSettings, getByok, saveByok } from '../lib/storage';
import { PRIVACY_URL } from '../lib/api';
import { HOSTED_CONNECT_URL, isConnected, disconnect } from '../lib/backend';
import { testOwnKey } from '../lib/ai-client';
import { redact } from '../lib/gemini';
import { PROVIDERS, listModels, isProvider } from '../lib/providers';
import { Button, Toggle, Field, inputClass } from './ui';

interface SettingsViewProps {
  settings: ExtensionSettings;
  connection: Connection;
  onSettingsSaved: (settings: ExtensionSettings) => void;
  onConnectionChanged: (c: Connection) => void;
  onBack: () => void;
}

type Feedback = { tone: 'success' | 'error'; message: string } | null;

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, connection, onSettingsSaved, onConnectionChanged, onBack }) => {
  const [feedback, setFeedback] = useState<Feedback>(null);
  // Bring your own key: lives in chrome.storage.local only (careeragent_byok), read and written here.
  const [byok, setByok] = useState<Byok>({ provider: 'gemini', geminiKey: '', model: '' });
  const [stored, setStored] = useState<Byok>({ provider: 'gemini', geminiKey: '', model: '' });
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | 'models' | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const info = PROVIDERS[byok.provider];

  useEffect(() => {
    getByok().then((b) => {
      setByok(b);
      setStored(b);
    });
  }, []);

  const signOut = async () => {
    await disconnect();
    onConnectionChanged({ mode: 'none' });
    setFeedback({ tone: 'success', message: 'Signed out. AI buttons are hidden until you sign in again.' });
  };

  const toggle = async (patch: Partial<ExtensionSettings>, message: string) => {
    const updated = { ...settings, ...patch };
    await saveSettings(updated);
    onSettingsSaved(updated);
    setFeedback({ tone: 'success', message });
  };

  const fail = (e: unknown) => setFeedback({ tone: 'error', message: redact(e instanceof Error ? e.message : String(e), byok.geminiKey) });

  const testKey = async () => {
    if (!byok.geminiKey.trim()) return setFeedback({ tone: 'error', message: 'Paste an API key first.' });
    setBusy('test');
    try {
      const r = await testOwnKey(byok.geminiKey.trim(), byok.model.trim(), byok.provider);
      setFeedback({ tone: 'success', message: `Key works with ${r.model}. Save it to use it.` });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const loadModels = async () => {
    setBusy('models');
    try {
      const list = await listModels(byok.provider, byok.geminiKey);
      setModels(list);
      setFeedback({ tone: 'success', message: `${list.length} models available to your key.` });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const pickProvider = (p: string) => {
    if (!isProvider(p) || p === byok.provider) return;
    setModels([]);
    setByok({ provider: p as Provider, geminiKey: '', model: '' });
  };

  const saveKey = async (next: Byok) => {
    setBusy('save');
    try {
      await saveByok(next);
      const b = await getByok();
      setByok(b);
      setStored(b);
      setFeedback({ tone: 'success', message: b.geminiKey ? `Saved. AI requests now go from this browser to ${PROVIDERS[b.provider].label} (${b.model || PROVIDERS[b.provider].defaultModel}); CareerAgent credits are not used.` : 'Key removed. AI goes through your CareerAgent account again.' });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const hostedConnected = isConnected(connection);
  const keyDirty = byok.geminiKey.trim() !== stored.geminiKey || byok.model.trim() !== stored.model || byok.provider !== stored.provider;

  return (
    <div className="space-y-3">
      <div className="pb-1">
        <h2 className="text-sm font-medium text-foreground">Settings</h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">Free with a CareerAgent account, or with your own AI key.</p>
      </div>

      {feedback && (
        <div role="status" className={`flex items-center gap-2 rounded-lg border p-2.5 text-xs ${feedback.tone === 'success' ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-destructive/20 bg-destructive/10 text-destructive'}`}>
          {feedback.tone === 'success' ? <CheckCircle2 className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
          <span className="font-medium leading-tight">{feedback.message}</span>
        </div>
      )}

      <section className="space-y-2 rounded-lg border border-border bg-card p-3.5" aria-labelledby="account">
        <h3 id="account" className="text-xs font-medium text-foreground">CareerAgent account</h3>
        <p className="text-[11px] text-muted-foreground">
          {hostedConnected
            ? `Signed in${connection.email ? ` as ${connection.email}` : ''} until ${new Date(connection.expiresAt!).toLocaleDateString()}; careeragent.fyi renews it while you use the dashboard. `
            : 'Sign in opens careeragent.fyi, which connects the extension. Autofill and tracking work without it; AI field mapping and draft answers need it or your own key below. '}
          {stored.geminiKey ? 'While your own key is saved, AI requests use it instead of your account.' : "AI requests count toward your account's AI allowance."}
        </p>
        <div className="flex gap-2">
          {!hostedConnected && (
            <Button size="sm" variant="primary" onClick={() => chrome.tabs.create({ url: HOSTED_CONNECT_URL })}>
              Sign in <ExternalLink />
            </Button>
          )}
          {connection.mode === 'hosted' && (
            <Button size="sm" variant="ghost" onClick={signOut}>
              Sign out
            </Button>
          )}
        </div>
      </section>

      <section className="space-y-2.5 rounded-lg border border-border bg-card p-3.5" aria-labelledby="byok">
        <h3 id="byok" className="text-xs font-medium text-foreground">AI with your own key</h3>
        <p className="text-[11px] text-muted-foreground">
          Pick a provider, paste its API key and AI field mapping and draft answers run on it. The key stays in this browser; requests go directly from here to the provider, count against your own quota under its terms, and nothing is sent to CareerAgent.{' '}
          <a href={info.keyUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            Get a key from {info.label}
          </a>
          .
        </p>
        <Field label="Provider">
          <select className={inputClass} value={byok.provider} onChange={(e) => pickProvider(e.target.value)}>
            {(Object.keys(PROVIDERS) as Provider[]).map((p) => (
              <option key={p} value={p}>{PROVIDERS[p].label}</option>
            ))}
          </select>
        </Field>
        <div className="flex flex-col gap-1">
          <label htmlFor="gemini-key" className="text-xs font-medium text-foreground">
            {info.label} API key
          </label>
          <div className="relative">
            <input
              id="gemini-key"
              className={`${inputClass} pr-9`}
              type={showKey ? 'text' : 'password'}
              value={byok.geminiKey}
              onChange={(e) => setByok({ ...byok, geminiKey: e.target.value })}
              placeholder={info.placeholder}
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
            />
            <button type="button" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? 'Hide key' : 'Show key'} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer">
              {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>
        <Field label="Model" hint={`Default ${info.defaultModel}. Load models lists what your key can use; any model id works.`}>
          <input className={inputClass} list="ai-models" value={byok.model} onChange={(e) => setByok({ ...byok, model: e.target.value })} placeholder={info.defaultModel} autoComplete="off" spellCheck={false} maxLength={128} />
        </Field>
        <datalist id="ai-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={loadModels} disabled={busy !== null || !byok.geminiKey.trim()}>
            {busy === 'models' ? 'Loading…' : 'Load models'}
          </Button>
          <Button size="sm" onClick={testKey} disabled={busy !== null || !byok.geminiKey.trim()}>
            {busy === 'test' ? 'Testing…' : 'Test key'}
          </Button>
          <Button size="sm" variant="primary" onClick={() => saveKey(byok)} disabled={busy !== null || !keyDirty || !byok.geminiKey.trim()}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </Button>
          {stored.geminiKey && (
            <Button size="sm" variant="ghost" onClick={() => saveKey({ provider: 'gemini', geminiKey: '', model: '' })} disabled={busy !== null}>
              Remove key
            </Button>
          )}
        </div>
        {stored.geminiKey && (
          <p className="text-[11px] text-muted-foreground">
            Using your {PROVIDERS[stored.provider].label} key with {stored.model || PROVIDERS[stored.provider].defaultModel}. If a request fails, you see the error; it is not retried through CareerAgent.
          </p>
        )}
      </section>

      <section className="space-y-2.5 rounded-lg border border-border bg-card p-3.5">
        <Toggle
          label="Add to pipeline when I submit an application"
          hint="On Greenhouse, Lever, Ashby and Workday, once the site confirms your application, the job is marked Applied."
          checked={settings.autoTrackOnSubmit}
          onChange={(v) => toggle({ autoTrackOnSubmit: v }, v ? 'Submitted applications will be added to your pipeline.' : 'Submitted applications are no longer tracked automatically.')}
        />
        <Toggle label="Mark Applied when I autofill" hint="Treats a successful autofill as an application." checked={settings.autoTrackOnAutofill} onChange={(v) => toggle({ autoTrackOnAutofill: v }, v ? 'Auto-log on autofill enabled.' : 'Auto-log on autofill disabled.')} />
        <Toggle label="Follow-up badge reminder (3 days)" hint="Shows a count on the icon when a follow-up is due." checked={settings.notificationsEnabled} onChange={(v) => toggle({ notificationsEnabled: v }, v ? 'Follow-up badge reminders enabled.' : 'Badge reminders disabled.')} />
        <div className="border-t border-border/60 pt-2.5">
          {settings.statsNoticeSeen === false && (
            <p className="mb-2 rounded-md bg-muted p-2 text-[11px] text-foreground">
              Anonymous stats sharing is now on by default. Turn it off below if you prefer.{' '}
              <button type="button" className="text-primary hover:underline" onClick={() => toggle({ statsNoticeSeen: true }, 'Got it.')}>Got it</button>
            </p>
          )}
          <Toggle
            label="Share anonymous stats with CareerAgent"
            hint="On by default. When on, sends the URL of a posting when you save it or a submit is confirmed, and the company name when you open a job, to show community response times. Never your profile, resume or answers."
            checked={settings.shareAnonymousStats}
            onChange={(v) => toggle({ shareAnonymousStats: v, statsNoticeSeen: true }, v ? 'Anonymous stats sharing on.' : 'Anonymous stats sharing off.')}
          />
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="mt-1 inline-block text-[11px] text-primary hover:underline">
            What is sent where (privacy policy)
          </a>
        </div>
        <div className="border-t border-border/60 pt-2.5">
          <Toggle
            label="Help improve autofill"
            hint="On by default. When on, and you are signed in, a form that autofill could not complete sends which required questions it missed: the question text, the kind of field (type, name, option labels), the answer the AI mapper picked for a field (the profile key, not your data) and the site address with ids, query and fragment removed. Never what you typed, your profile, resume, answers or email."
            checked={settings.shareFieldReports !== false}
            onChange={(v) => toggle({ shareFieldReports: v }, v ? 'Field reports on.' : 'Field reports off.')}
          />
        </div>
        <p className="text-[11px] text-muted-foreground">Keyboard: Alt+Shift+F autofills the current page. Change it at chrome://extensions/shortcuts.</p>
      </section>

      <Button size="sm" onClick={onBack}>
        Back
      </Button>
    </div>
  );
};
