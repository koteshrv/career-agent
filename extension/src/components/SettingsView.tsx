import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, ExternalLink, Cloud, Server } from 'lucide-react';
import { ExtensionSettings, Connection } from '../types';
import { saveSettings } from '../lib/storage';
import { PRIVACY_URL } from '../lib/api';
import { HOSTED_SIGNIN_URL, connectHosted, loginSelfHost, parseBackendUrl, disconnect } from '../lib/backend';
import { BridgeError } from '../lib/messages';
import { Button, Field, Toggle, inputClass } from './ui';

interface SettingsViewProps {
  settings: ExtensionSettings;
  connection: Connection;
  onSettingsSaved: (settings: ExtensionSettings) => void;
  onConnectionChanged: (c: Connection) => void;
  onBack: () => void;
}

type Feedback = { tone: 'success' | 'error'; message: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, connection, onSettingsSaved, onConnectionChanged, onBack }) => {
  const [mode, setMode] = useState<'hosted' | 'selfhost'>(connection.mode === 'selfhost' ? 'selfhost' : 'hosted');
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl ?? 'http://localhost:8000');
  const [username, setUsername] = useState(connection.username ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  let insecure = false;
  try {
    insecure = parseBackendUrl(baseUrl).insecure;
  } catch {
    // reported on login
  }

  const checkHosted = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const email = await connectHosted();
      onConnectionChanged({ mode: 'hosted', email: email ?? undefined });
      setFeedback(email ? { tone: 'success', message: `Signed in as ${email}.` } : { tone: 'error', message: 'Not signed in yet. Sign in on careeragent.fyi, then check again.' });
    } catch (e) {
      setFeedback({ tone: 'error', message: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  // Re-read the hosted session whenever Settings opens on it: signing in happens in a careeragent.fyi tab.
  useEffect(() => {
    if (connection.mode === 'hosted') checkHosted();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseHosted = () => {
    setMode('hosted');
    checkHosted();
  };

  const loginSelf = () => {
    let parsed: ReturnType<typeof parseBackendUrl>;
    try {
      parsed = parseBackendUrl(baseUrl);
    } catch (e) {
      return setFeedback({ tone: 'error', message: errText(e) });
    }
    if (!username.trim() || !password) return setFeedback({ tone: 'error', message: 'Enter your CareerAgent username and password.' });
    // permissions.request must run before any await to keep the click's user gesture.
    const granted = chrome.permissions.request({ origins: [parsed.permission] });
    setBusy(true);
    setFeedback(null);
    granted
      .then((ok) => {
        if (!ok) throw new BridgeError('BAD_PAYLOAD', `CareerAgent needs permission to reach ${parsed.base}.`);
        return loginSelfHost(parsed.base, username, password);
      })
      .then((c) => {
        setPassword('');
        onConnectionChanged(c);
        setFeedback({ tone: 'success', message: `Connected to ${c.baseUrl} as ${c.username}.` });
      })
      .catch((e) => setFeedback({ tone: 'error', message: errText(e) }))
      .finally(() => setBusy(false));
  };

  const signOut = async () => {
    await disconnect();
    onConnectionChanged({ mode: 'none' });
    setFeedback({ tone: 'success', message: 'Disconnected. AI buttons are hidden until you connect again.' });
  };

  const toggle = async (patch: Partial<ExtensionSettings>, message: string) => {
    const updated = { ...settings, ...patch };
    await saveSettings(updated);
    onSettingsSaved(updated);
    setFeedback({ tone: 'success', message });
  };

  const selfConnected = connection.mode === 'selfhost' && !!connection.token;
  const hostedConnected = connection.mode === 'hosted' && !!connection.email;

  return (
    <div className="space-y-3">
      <div className="pb-1">
        <h2 className="text-sm font-medium text-foreground">Settings</h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">Free, no API keys. AI answers come from the CareerAgent you connect.</p>
      </div>

      {feedback && (
        <div role="status" className={`flex items-center gap-2 rounded-lg border p-2.5 text-xs ${feedback.tone === 'success' ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-destructive/20 bg-destructive/10 text-destructive'}`}>
          {feedback.tone === 'success' ? <CheckCircle2 className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
          <span className="font-medium leading-tight">{feedback.message}</span>
        </div>
      )}

      <section className="space-y-3 rounded-lg border border-border bg-card p-3.5" aria-labelledby="connect-to">
        <h3 id="connect-to" className="text-xs font-medium text-foreground">Connect to</h3>
        <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-labelledby="connect-to">
          {([
            ['hosted', 'CareerAgent', <Cloud key="c" />],
            ['selfhost', 'My self-hosted', <Server key="s" />],
          ] as const).map(([m, label, icon]) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => (m === 'hosted' ? chooseHosted() : setMode('selfhost'))}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium cursor-pointer [&_svg]:size-3.5 ${mode === m ? 'border-primary/50 bg-primary/10 text-primary ring-1 ring-primary/40' : 'border-border/80 bg-secondary text-foreground hover:bg-secondary/80'}`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>

        {mode === 'hosted' ? (
          <div className="space-y-2">
            <p className="text-[11px] text-muted-foreground">
              {hostedConnected ? `Signed in as ${connection.email}. ` : 'Uses your careeragent.fyi account: sign in there, then check again here. '}
              AI requests count toward your account's AI allowance.
            </p>
            <div className="flex gap-2">
              {!hostedConnected && (
                <Button size="sm" variant="primary" onClick={() => chrome.tabs.create({ url: HOSTED_SIGNIN_URL })}>
                  Sign in <ExternalLink />
                </Button>
              )}
              <Button size="sm" onClick={checkHosted} disabled={busy}>
                {busy ? 'Checking…' : 'Check sign-in'}
              </Button>
              {connection.mode === 'hosted' && (
                <Button size="sm" variant="ghost" onClick={signOut}>
                  Disconnect
                </Button>
              )}
            </div>
          </div>
        ) : selfConnected ? (
          <div className="space-y-2">
            <p className="text-[11px] text-muted-foreground">
              Connected to <span className="font-medium text-foreground">{connection.baseUrl}</span> as {connection.username}. AI uses the provider configured in your CareerAgent.
            </p>
            <Button size="sm" variant="ghost" onClick={signOut}>
              Log out
            </Button>
          </div>
        ) : (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              loginSelf();
            }}
          >
            <Field label="CareerAgent address" hint={insecure ? 'Plain http to another machine sends your password unencrypted. Prefer https.' : 'The address your CareerAgent container answers on.'}>
              <input className={inputClass} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:8000" autoComplete="url" />
            </Field>
            <Field label="Username">
              <input className={inputClass} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            </Field>
            <Field label="Password">
              <input className={inputClass} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            <Button type="submit" size="sm" variant="primary" disabled={busy}>
              {busy ? 'Logging in…' : 'Log in'}
            </Button>
          </form>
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
          <Toggle
            label="Share anonymous stats with CareerAgent"
            hint="Off by default. When on, sends the URL of a posting when you save it or a submit is confirmed, and the company name when you open a job, to show community response times. Never your profile, resume or answers."
            checked={settings.shareAnonymousStats}
            onChange={(v) => toggle({ shareAnonymousStats: v }, v ? 'Anonymous stats sharing on.' : 'Anonymous stats sharing off.')}
          />
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="mt-1 inline-block text-[11px] text-primary hover:underline">
            What is sent where (privacy policy)
          </a>
        </div>
        <p className="text-[11px] text-muted-foreground">Keyboard: Alt+Shift+F autofills the current page. Change it at chrome://extensions/shortcuts.</p>
      </section>

      <Button size="sm" onClick={onBack}>
        Back
      </Button>
    </div>
  );
};
