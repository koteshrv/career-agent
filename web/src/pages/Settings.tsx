import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Trash2, RefreshCw, Moon, Sun, Monitor, Download, Upload, Lock } from 'lucide-react';
import { clearPageCache } from '../lib/pageCache';

import { downloadAccountExport, parseBackup, restoreBackup, describeBackup, type Backup } from '../lib/backup';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { SegmentedControl } from '../components/ui/segmented';
import { PALETTES, getPalette, setPalette, type PaletteId } from '../lib/palette';
import { Page, PageHeader, Section } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { hydrateFromExtension, LEGACY_KEYS } from '../lib/profileStorage';
import { EXTENSION_STATE_EVENT, getHostedState, type HostedState } from '../lib/extensionBridge';
import { InstallExtension } from '../components/InstallExtension';
import { useTheme } from '../components/ThemeProvider';
import { cn } from '../lib/utils';
import { usePublicConfig, usePushKey, useServerProfile, useTelegramStatus } from '../lib/saas/hooks';
import { ApiError, saas } from '../lib/saas/client';
import { pushServerProfile } from '../lib/serverProfile';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../lib/push';
import { iosNotInstalled, promptInstall, useInstallPrompt } from '../lib/install';
import { BETA_FREE } from '../lib/beta';
import { useAuth } from '../context/AuthContext';

export function Settings() {
  const { theme, setTheme } = useTheme();
  const [palette, setPaletteState] = useState<PaletteId>(getPalette);
  const toast = useToast();
  // undefined while checking, null when the extension does not answer.
  const [ext, setExt] = useState<HostedState | null | undefined>(undefined);
  const detected = ext === undefined ? null : ext !== null;
  const linked = ext?.mode === 'selfhost' || (ext?.mode === 'hosted' && !!ext.expiresAt);
  const [checking, setChecking] = useState(false);
  // Pings again once GET /v1/config names the extension id.
  const configuredId = usePublicConfig().data?.extension.id;
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingImport, setPendingImport] = useState<Backup | null>(null);
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  const session = useAuth().session;
  const signedIn = Boolean(session);
  const exportData = async () => {
    setBusy('export');
    try {
      await downloadAccountExport();
      toast('Your data was downloaded', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(null);
    }
  };
  const pickImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setPendingImport(parseBackup(await file.text()));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  };
  const runImport = async () => {
    if (!pendingImport) return;
    setBusy('import');
    try {
      const what = await restoreBackup(pendingImport);
      toast(`Added to your account: ${what}`, 'success');
      setPendingImport(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(null);
    }
  };
  // Opt-in: off until the user turns it on.
  const [telemetry, setTelemetry] = useState(() => localStorage.getItem('careeragent_telemetry') === 'true');

  const check = async () => {
    setChecking(true);
    const h = await getHostedState();
    setExt(h);
    const ok = h !== null;
    if (ok) await hydrateFromExtension();
    setChecking(false);
    return ok;
  };

  useEffect(() => {
    let cancelled = false;
    const read = () => getHostedState().then((h) => {
      if (!cancelled) setExt(h);
    });
    void read();
    // The account hook connects the extension on its own a moment after sign-in; show it when it does.
    window.addEventListener(EXTENSION_STATE_EVENT, read);
    return () => {
      cancelled = true;
      window.removeEventListener(EXTENSION_STATE_EVENT, read);
    };
  }, [configuredId]);

  return (
    <Page>
      <PageHeader title="Settings" />

      <Section
        id="extension"
        title="Browser extension"
        description="The official Chrome extension autofills applications and saves postings from job boards to your pipeline, which this site moves into your account. It connects to your account by itself while you are signed in here, for AI help with application forms."
        panel
        actions={
          <span
            className={cn(
              'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 text-sm font-medium',
              linked ? 'bg-success-soft text-success' : 'bg-muted text-muted-foreground'
            )}
          >
            <span aria-hidden="true" className={cn('size-2 rounded-full', linked ? 'bg-success' : 'bg-muted-foreground')} />
            {ext === undefined ? 'Checking' : ext === null ? 'Not installed' : ext.mode === 'selfhost' ? 'Connected to self-host' : linked ? `Connected${session?.user.email ? ` as ${session.user.email}` : ' to CareerAgent'}` : 'Not connected'}
          </span>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={async () => {
                const ok = await check();
                toast(ok ? 'Extension connected. Profile and pipeline synced.' : 'Extension not reachable. Is it installed and turned on in this browser?', ok ? 'success' : 'error');
              }}
              disabled={checking}
            >
              <RefreshCw className={checking ? 'animate-spin' : ''} />
              {detected ? 'Sync now' : 'Check connection'}
            </Button>
            {detected && !linked && (
              <Button asChild variant="primary">
                <Link to="/extension/connect">Reconnect</Link>
              </Button>
            )}
            {!detected && <InstallExtension />}
          </div>
        </div>
      </Section>

      <Section id="appearance" title="Appearance">
        <div className="flex flex-col gap-4">
        <SegmentedControl
          ariaLabel="Theme"
          value={theme}
          onChange={(v) => setTheme(v)}
          options={[
            { value: 'system', label: <span className="inline-flex items-center gap-1.5"><Monitor className="size-4" />System</span> },
            { value: 'light', label: <span className="inline-flex items-center gap-1.5"><Sun className="size-4" />Light</span> },
            { value: 'dark', label: <span className="inline-flex items-center gap-1.5"><Moon className="size-4" />Dark</span> },
          ]}
        />
        <div role="radiogroup" aria-label="Palette" className="flex flex-wrap gap-2">
          {PALETTES.map((p) => {
            const selected = p.id === palette;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => { setPalette(p.id); setPaletteState(p.id); }}
                className={cn(
                  'inline-flex h-9 items-center gap-2 rounded-xs border px-3 text-sm font-medium transition-colors cursor-pointer',
                  selected ? 'border-foreground bg-muted text-foreground' : 'border-border-strong bg-card text-muted-foreground hover:text-foreground'
                )}
              >
                <span aria-hidden="true" className="flex -space-x-1">
                  {p.swatch.map((c) => (
                    <span key={c} className="size-3.5 rounded-full border border-border-strong" style={{ backgroundColor: c }} />
                  ))}
                </span>
                {p.label}
              </button>
            );
          })}
        </div>
        </div>
      </Section>

      <NotificationsSection />

      <Section
        id="data"
        title="Your data"
        description={
          <>
            Your profile, search defaults, pipeline, match scores, drafts and saved answers are kept in your account, so every device you sign in on shows the same. Notes, drafts, saved answers and the profile are encrypted on our servers; we never sell any of it. The account also keeps your email{BETA_FREE ? '' : ', billing records'} and, where you add them, resume PDFs, saved documents, push subscriptions and your Telegram chat id; AI requests go to Google Gemini in the US. Deleting your account deletes all of it. The extension keeps its own copy on your computer until its next version.{' '}
            <Link to="/privacy" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Privacy policy</Link>
          </>
        }
      >
        {/* Hidden during the beta: the default (off) stays. */}
        {!BETA_FREE && (
        <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
          <input
            type="checkbox"
            checked={telemetry}
            onChange={(e) => {
              setTelemetry(e.target.checked);
              localStorage.setItem('careeragent_telemetry', String(e.target.checked));
            }}
            className="mt-0.5 size-4 accent-primary"
          />
          <span>
            <span className="block text-base font-medium text-foreground">Contribute to the community index</span>
            <span className="block text-sm text-muted-foreground mt-1">Off unless you turn it on. When on, the extension shares the job descriptions it sees on supported job boards, anonymous application outcomes (company and stage) for company response statistics, and autofill success counts. It never sends your name, email, resume or AI keys.</span>
          </span>
        </label>
        )}
        {/* Download, import, AI activity log and clear: hidden during the beta. */}
        {!BETA_FREE && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button onClick={exportData} disabled={busy !== null || !signedIn} title={signedIn ? 'One JSON file with everything your account holds: profile, pipeline, scores, drafts, saved answers, resumes and documents.' : 'Sign in to download your data'}>
            <Download />
            {busy === 'export' ? 'Preparing' : 'Download your data'}
          </Button>
          {signedIn && (
            <Button asChild disabled={busy !== null}>
              <label className="cursor-pointer" title="A backup file from an earlier version: what your account lacks is added">
                <Upload />
                Import backup
                <input type="file" accept="application/json,.json" onChange={pickImport} className="sr-only" />
              </label>
            </Button>
          )}
          <Button asChild>
            <Link to="/settings/activity">View AI activity log</Link>
          </Button>
          <Button variant="danger" onClick={() => setConfirmClear(true)}>
            <Trash2 />
            Clear this browser
          </Button>
        </div>
        )}
      </Section>

      

      <Dialog
        open={pendingImport !== null}
        onClose={() => setPendingImport(null)}
        title="Import this backup?"
        description={pendingImport ? `Exported ${new Date(pendingImport.exportedAt).toLocaleString()}: ${describeBackup(pendingImport)}.` : ''}
        footer={
          <>
            <Button onClick={() => setPendingImport(null)} disabled={busy === 'import'}>Cancel</Button>
            <Button variant="primary" onClick={runImport} disabled={busy === 'import'}>{busy === 'import' ? 'Importing' : 'Add to my account'}</Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">What your account does not have yet is added; nothing in it is overwritten. Resumes in the file go back to the extension.</p>
      </Dialog>

      <Dialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear this browser?"
        description="Cached job pages, the activity log and anything this browser kept from before your account (not yet moved into it) are removed. Your account's data stays; the extension keeps its own copy until you clear it there."
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmClear(false)}>Keep</Button>
            <Button
              variant="danger"
              onClick={async () => {
                // Everything about the user in this browser; display preferences and the extension id stay.
                for (const k of [...Object.values(LEGACY_KEYS), 'careeragent_onboarded']) localStorage.removeItem(k);
                sessionStorage.removeItem('careeragent_api_logs');
                sessionStorage.removeItem('careeragent_draft_context');
                await clearPageCache();
                window.location.reload();
              }}
            >
              Clear
            </Button>
          </>
        }
      >
      </Dialog>

    </Page>
  );
}

/**
 * Push for new matches, plus how to install the app. The switch shows only signed in, in a browser with push, on an
 * API that has /v1/push/key; on iOS that means the Home Screen app, so a Safari tab gets the install steps instead.
 * Permission is asked on the switch's click, never on load.
 */
/** During the beta the alerts are shown but not offered: the same three rows for everyone, signed in or not, controls disabled. */
function ComingSoonAlerts() {
  const soon = <span className="ml-1 rounded-full bg-muted px-2 py-0.5 align-middle text-xs font-medium text-muted-foreground">Coming soon</span>;
  const row = 'flex flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-card p-3.5';
  return (
    <>
      <div className={row}>
        <span className="flex min-w-0 flex-1 basis-64 items-start gap-3">
          <input type="checkbox" role="switch" disabled aria-labelledby="soon-push" className="mt-0.5 size-4 cursor-not-allowed accent-primary" />
          <span>
            <span id="soon-push" className="block text-base font-medium text-foreground">New match alerts on this device {soon}</span>
            <span className="mt-1 block text-sm text-muted-foreground">A notification when your account finds postings that match your profile; tap it to open For you.</span>
          </span>
        </span>
      </div>
      <div className={row}>
        <span className="min-w-0 flex-1 basis-64">
          <span id="soon-digest" className="block text-base font-medium text-foreground">Email digest {soon}</span>
          <span className="mt-1 block text-sm text-muted-foreground">Your new matches in one email, daily or weekly, with a one-click unsubscribe.</span>
        </span>
        <div role="group" aria-labelledby="soon-digest" className="inline-flex gap-0.5 rounded-xs bg-muted p-0.5">
          {['Off', 'Weekly', 'Daily'].map((l) => (
            <button key={l} type="button" disabled className="cursor-not-allowed rounded-xs px-2.5 py-1 text-sm text-muted-foreground">{l}</button>
          ))}
        </div>
      </div>
      <div className={row}>
        <span className="min-w-0 flex-1 basis-64">
          <span id="soon-telegram" className="block text-base font-medium text-foreground">Telegram alerts {soon}</span>
          <span className="mt-1 block text-sm text-muted-foreground">A Telegram message with your new matches after each match run.</span>
        </span>
        <Button size="sm" disabled aria-describedby="soon-telegram">Connect</Button>
      </div>
    </>
  );
}

function NotificationsSection() {
  const toast = useToast();
  const supported = pushSupported();
  const { data } = usePushKey();
  const { session } = useAuth();
  const installPrompt = useInstallPrompt();
  const ios = iosNotInstalled();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!supported || !data) return;
    currentSubscription().then((s) => setOn(Boolean(s) && Notification.permission === 'granted'), () => setOn(false));
  }, [supported, data]);
  const canPush = supported && Boolean(data?.publicKey);
  // Self-hosted builds have no push, alerts or help pages.
  if (import.meta.env.VITE_APP_MODE === 'selfhosted' || (!BETA_FREE && !canPush && !installPrompt && !ios && !session)) return null;
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  // The match cron only runs for the retired Pro tier (src/saas/matching.ts in the API); the 149 Pro pass never gets a push.
  const pro = session?.subscription?.plan === 'pro';

  const toggle = async () => {
    if (!data?.publicKey) return;
    setBusy(true);
    try {
      if (on) {
        await disablePush();
        setOn(false);
        toast('Notifications off for this browser', 'success');
      } else {
        const permission = await enablePush(data.publicKey);
        setOn(permission === 'granted');
        if (permission === 'granted') toast(pro ? 'Notifications on. New matches will show up here.' : 'Notifications on. Match alerts are not switched on for your plan yet.', 'success');
        else toast(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser\u2019s site settings.' : 'Notifications stay off until you allow them.', 'error');
      }
    } catch (e) {
      toast(`Could not change notifications: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section id="notifications" title="Notifications">
      <div className="space-y-3">
        {BETA_FREE ? (
          <ComingSoonAlerts />
        ) : (
          <>
        {canPush && (
          <label className="flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
            <input
              type="checkbox"
              role="switch"
              checked={Boolean(on)}
              disabled={busy || on === null || (blocked && !on)}
              onChange={toggle}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              <span className="block text-base font-medium text-foreground">New match alerts on this device <ProBadge /></span>
              <span className="block text-sm text-muted-foreground mt-1">
                {blocked && !on
                  ? 'Notifications are blocked for this site. Allow them in your browser\u2019s site settings, then come back.'
                  : 'A notification when your account finds postings that match your profile; tap it to open For you. Your browser asks for permission when you turn this on. Each device is switched on separately.'}
              </span>
              {!pro && (
                <span className="block text-sm text-muted-foreground mt-1">
                  Alerts come from background matching, which is not switched on for any plan yet. You can turn this on, but nothing is sent.
                </span>
              )}
            </span>
          </label>
        )}
        {session && <EmailDigestRow pro={pro} />}
        {session && <TelegramRow pro={pro} />}
          </>
        )}
        {installPrompt && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-3.5">
            <span className="text-sm text-muted-foreground">Open CareerAgent from your home screen, like an app.</span>
            <Button size="sm" variant="primary" onClick={() => void promptInstall()}>Add CareerAgent to your home screen</Button>
          </div>
        )}
        {ios && (
          <p className="rounded-md border border-border bg-card p-3.5 text-sm text-muted-foreground">
            On iPhone and iPad, match alerts work only from the Home Screen app (iOS 16.4 or later). In Safari, tap <span className="text-foreground">Share</span>, then <span className="text-foreground">Add to Home Screen</span>, open CareerAgent from there and turn alerts on here.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          <Link to="/help/install-and-notifications" className="underline underline-offset-4">How installing and match alerts work</Link>
        </p>
      </div>
    </Section>
  );
}

const ProBadge = () => <span className="ml-1 rounded-full bg-muted px-2 py-0.5 align-middle text-xs font-medium text-muted-foreground">Soon</span>;
const ProOnly = ({ what }: { what: string }) => (
  <span className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
    <Lock className="size-3.5 shrink-0" aria-hidden="true" />
    <span>{what} are not switched on for any plan yet.</span>
  </span>
);

type DigestChoice = 'off' | 'weekly' | 'daily';

/** The email digest (POST /v1/cron/digest in the API): off by default, and not switched on for any plan yet. */
function EmailDigestRow({ pro }: { pro: boolean }) {
  const toast = useToast();
  const { data, mutate } = useServerProfile();
  const [busy, setBusy] = useState(false);
  const p = data?.profile;
  const value: DigestChoice = !pro || !p?.digest_enabled ? 'off' : p.digest_frequency === 'daily' ? 'daily' : 'weekly';
  const change = async (v: DigestChoice) => {
    if (!pro || busy || v === value) return;
    setBusy(true);
    try {
      const profile = await pushServerProfile(v === 'off' ? { digest_enabled: false } : { digest_enabled: true, digest_frequency: v });
      await mutate({ profile }, { revalidate: false });
      toast(v === 'off' ? 'Email digest off' : v === 'daily' ? 'You will get a daily email when there are new matches' : 'You will get a weekly email on Mondays when there are new matches', 'success');
    } catch (e) {
      toast(`Could not change the email digest: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-card p-3.5">
      <span className="min-w-0 flex-1 basis-64">
        <span id="digest-label" className="block text-base font-medium text-foreground">Email digest <ProBadge /></span>
        <span className="block text-sm text-muted-foreground mt-1">New matches at or above your minimum score, in one email to your account address. Every email has a one-click unsubscribe.</span>
        {!pro && <ProOnly what="Email digests" />}
      </span>
      <div className={cn(!pro && 'pointer-events-none opacity-50')} aria-disabled={!pro || busy}>
        <SegmentedControl<DigestChoice>
          ariaLabel="Email digest"
          size="sm"
          value={value}
          onChange={change}
          options={[{ value: 'off', label: 'Off' }, { value: 'weekly', label: 'Weekly' }, { value: 'daily', label: 'Daily' }]}
        />
      </div>
    </div>
  );
}

/**
 * Telegram alerts (POST /v1/telegram/link in the API): Connect opens the bot with a one-time code, the user taps
 * Start there, and this row polls until the API has the link. Hidden on an API without the routes or the bot.
 */
function TelegramRow({ pro }: { pro: boolean }) {
  const toast = useToast();
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, mutate } = useTelegramStatus(waiting);
  const { data: sp, mutate: mutateProfile } = useServerProfile();
  const linked = Boolean(data?.linked);
  const blocked = linked && Boolean(data?.blocked);
  const instant = sp?.profile ? sp.profile.telegram_instant !== false : null;
  if (!data?.available) return null;

  const toggleInstant = async () => {
    if (instant === null) return;
    setBusy(true);
    try {
      const profile = await pushServerProfile({ telegram_instant: !instant });
      await mutateProfile({ profile }, { revalidate: false });
      toast(instant ? 'Instant Telegram alerts off' : 'Instant Telegram alerts on', 'success');
    } catch (e) {
      toast(`Could not change Telegram alerts: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const sendTest = async () => {
    setBusy(true);
    try {
      await saas().telegramTest();
      toast('Test alert sent. Check Telegram.', 'success');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'telegram_blocked') void mutate();
      toast(`Could not send the test alert: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };


  const connect = async () => {
    // Opened inside the click, before the await, so a popup blocker lets it through.
    const tab = window.open('', '_blank');
    setBusy(true);
    try {
      const { url } = await saas().telegramLink();
      if (tab) tab.location.href = url;
      else window.location.href = url;
      setWaiting(true);
      setTimeout(() => setWaiting(false), 15 * 60_000); // the code's lifetime
      void mutate();
    } catch (e) {
      tab?.close();
      toast(`Could not connect Telegram: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      await saas().telegramUnlink();
      setWaiting(false);
      await mutate({ ...data, linked: false, username: null, linked_at: null }, { revalidate: false });
      toast('Telegram disconnected', 'success');
    } catch (e) {
      toast(`Could not disconnect Telegram: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-card p-3.5">
      <span className="min-w-0 flex-1 basis-64">
        <span className="block text-base font-medium text-foreground">Telegram alerts <ProBadge /></span>
        <span className="block text-sm text-muted-foreground mt-1">
          {blocked
            ? 'Telegram says the bot was blocked, so alerts are paused. Connect again to resume them.'
            : linked
              ? <>Connected{data.username ? <> as <span className="text-foreground">@{data.username}</span></> : ''}. Send /stop to the bot or disconnect here to end alerts.</>
              : waiting
                ? 'Tap Start in Telegram to finish. This updates on its own.'
                : 'Get a Telegram message as soon as a new job matches your profile. We store your Telegram chat id and username.'}
        </span>
        {linked && !blocked && (
          <label className="mt-3 flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              role="switch"
              checked={instant !== false}
              disabled={busy || instant === null}
              onChange={toggleInstant}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              <span className="block text-sm font-medium text-foreground">Instant alerts</span>
              <span className="block text-sm text-muted-foreground">A message for each new match at or above your minimum score, a few at a time at most, after each background match run.</span>
            </span>
          </label>
        )}
        {!pro && <ProOnly what="Telegram alerts" />}
      </span>
      {linked && !blocked ? (
        <span className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={sendTest} disabled={busy}>Send test alert</Button>
          <Button size="sm" variant="danger" onClick={disconnect} disabled={busy}>Disconnect</Button>
        </span>
      ) : (
        <Button size="sm" variant={pro ? 'primary' : 'secondary'} onClick={connect} disabled={!pro || busy}>
          {pro ? null : <Lock aria-hidden="true" />}
          {waiting ? 'Open Telegram again' : blocked ? 'Reconnect Telegram' : 'Connect'}
          {pro && <ExternalLink />}
        </Button>
      )}
    </div>
  );
}
