import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-react';
import { ExtensionSettings, Connection } from '../types';
import { saveSettings } from '../lib/storage';
import { PRIVACY_URL } from '../lib/api';
import { HOSTED_CONNECT_URL, isConnected, disconnect, aiUsage, type AiUsage } from '../lib/backend';
import { CAREERAGENT_WEB_URL } from '../lib/api';
import { Button, Toggle } from './ui';
import { ModeSettings } from './ModeSettings';
import { ProfileEditor } from './ProfileEditor';
import type { ModeConfig } from '../lib/mode';

interface SettingsViewProps {
  settings: ExtensionSettings;
  connection: Connection;
  modeConfig: ModeConfig;
  onModeChanged: (c: ModeConfig) => void;
  onSettingsSaved: (settings: ExtensionSettings) => void;
  onConnectionChanged: (c: Connection) => void;
}

type Feedback = { tone: 'success' | 'error'; message: string } | null;

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, connection, modeConfig, onModeChanged, onSettingsSaved, onConnectionChanged }) => {
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirmDisableSharing, setConfirmDisableSharing] = useState(false);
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

  const cloud = modeConfig.mode === 'cloud';
  const hostedConnected = cloud && isConnected(connection);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  useEffect(() => {
    if (hostedConnected) aiUsage().then(setUsage);
    else setUsage(null);
  }, [hostedConnected]);
  const left = usage ? Math.max(0, usage.total - usage.used) + usage.bonus : 0;
  const pct = usage && usage.total > 0 ? Math.min(100, (usage.used / usage.total) * 100) : 0;

  return (
    <div className="space-y-3">
      <div className="pb-1">
        <h2 className="text-sm font-medium text-foreground">Settings</h2>
      </div>

      {feedback && (
        <div role="status" className={`flex items-center gap-2 rounded-lg border p-2.5 text-xs ${feedback.tone === 'success' ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-destructive/20 bg-destructive/10 text-destructive'}`}>
          {feedback.tone === 'success' ? <CheckCircle2 className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
          <span className="font-medium leading-tight">{feedback.message}</span>
        </div>
      )}

      <ModeSettings config={modeConfig} connection={connection} onChange={onModeChanged} />

      {cloud && (
      <section className="space-y-2 rounded-lg border border-border bg-card p-3.5" aria-labelledby="account">
        <h3 id="account" className="text-xs font-medium text-foreground">CareerAgent account</h3>
        <p className="text-[11px] text-muted-foreground">
          {hostedConnected
            ? `Signed in${connection.email ? ` as ${connection.email}` : ''} until ${new Date(connection.expiresAt!).toLocaleDateString()}; careeragent.fyi renews it while you use the dashboard. `
            : 'Sign in opens careeragent.fyi, which connects the extension. Autofill and tracking work without it; AI autofill and draft answers need it. '}
          AI requests count toward your account's AI allowance.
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
      )}

      {!cloud && <ProfileEditor />}

      {usage && (
        <section className="space-y-2 rounded-lg border border-border bg-card p-3.5" aria-labelledby="ai-usage">
          <div className="flex items-baseline justify-between">
            <h3 id="ai-usage" className="text-xs font-medium text-foreground">AI usage</h3>
            <span className="text-[11px] capitalize text-muted-foreground">{usage.plan} plan</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={usage.total} aria-valuenow={usage.used}>
            <div className={`h-full rounded-full ${left === 0 ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[11px] text-muted-foreground">
            {usage.used} of {usage.total} credits used this month{usage.bonus > 0 ? `, plus ${usage.bonus} bonus` : ''}
            {usage.resetsAt ? `. Resets ${new Date(usage.resetsAt).toLocaleDateString()}` : ''}.
          </p>
          {usage.byFeature.length > 0 && (
            <dl className="space-y-0.5 border-t border-border/60 pt-2 text-[11px]">
              {usage.byFeature.map(([name, n]) => (
                <div key={name} className="flex justify-between">
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="tabular-nums text-foreground">{n}</dd>
                </div>
              ))}
            </dl>
          )}
          {left === 0 && (
            <a href={`${CAREERAGENT_WEB_URL}/pricing`} target="_blank" rel="noreferrer" className="inline-block text-[11px] text-primary hover:underline">
              Out of credits. Upgrade for more
            </a>
          )}
        </section>
      )}

      <section className="space-y-2.5 rounded-lg border border-border bg-card p-3.5">
        <Toggle
          label="Add to pipeline when I submit an application"
          hint="When Greenhouse, Lever, Ashby or Workday confirms your application, the job is added to your pipeline as Applied."
          checked={settings.autoTrackOnSubmit}
          onChange={(v) => toggle({ autoTrackOnSubmit: v }, v ? 'Submitted applications will be added to your pipeline.' : 'Submitted applications are no longer tracked automatically.')}
        />
        <Toggle label="Mark Applied when I autofill" hint="Any site: after a successful autofill, the job is added to your pipeline as Applied, even before you submit." checked={settings.autoTrackOnAutofill} onChange={(v) => toggle({ autoTrackOnAutofill: v }, v ? 'Auto-log on autofill enabled.' : 'Auto-log on autofill disabled.')} />
        <Toggle label="Follow-up badge reminder (3 days)" hint="Shows a count on the icon when a follow-up is due." checked={settings.notificationsEnabled} onChange={(v) => toggle({ notificationsEnabled: v }, v ? 'Follow-up badge reminders enabled.' : 'Badge reminders disabled.')} />
        <div className="border-t border-border/60 pt-2.5">
          {settings.statsNoticeSeen === false && (
            <p className="mb-2 rounded-md bg-muted p-2 text-[11px] text-foreground">
              Anonymous stats sharing is now on by default. Turn it off below if you prefer.{' '}
              <button type="button" className="text-primary hover:underline" onClick={() => toggle({ statsNoticeSeen: true }, 'Got it.')}>Got it</button>
            </p>
          )}
          <Toggle
            label="Share anonymous data with CareerAgent"
            hint="On by default, in every mode, and always sent to CareerAgent (never to your own server or AI provider). Sends the URL of a posting when you save it or a submit is confirmed, the company name when you open a job, and, when signed in to CareerAgent, which required questions autofill missed (question text, field kind, the profile key the AI picked, the site address without ids or query). Never what you typed, your profile, resume, answers or email. Turn it off and you won't receive the crowdsourced insights built from this data (community response times and more) as they arrive."
            checked={settings.shareAnonymousStats}
            onChange={(v) => {
              if (!v) {
                setConfirmDisableSharing(true);
                return;
              }
              setConfirmDisableSharing(false);
              void toggle({ shareAnonymousStats: true, shareFieldReports: true, statsNoticeSeen: true }, 'Anonymous data sharing on.');
            }}
          />
          {confirmDisableSharing && (
            <div role="alertdialog" aria-label="Confirm turning off anonymous data sharing" className="mt-2 rounded-md border border-border bg-muted p-2.5 text-[11px] text-foreground space-y-2">
              <p className="leading-snug">
                Turn off anonymous data sharing? You won&apos;t receive the crowdsourced insights built from it (community response times and more) as they arrive.
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmDisableSharing(false)}
                >
                  Keep on
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setConfirmDisableSharing(false);
                    void toggle({ shareAnonymousStats: false, shareFieldReports: false, statsNoticeSeen: true }, "Anonymous data sharing off. You won't receive crowdsourced insights.");
                  }}
                >
                  Turn off
                </Button>
              </div>
            </div>
          )}
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="mt-1 inline-block text-[11px] text-primary hover:underline">
            What is sent where (privacy policy)
          </a>
        </div>
        <p className="text-[11px] text-muted-foreground">Keyboard: Alt+Shift+F autofills the current page. Change it at chrome://extensions/shortcuts.</p>
      </section>
    </div>
  );
};
