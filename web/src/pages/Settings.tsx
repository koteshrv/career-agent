import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, RefreshCw, Moon, Sun, Monitor, Lock } from 'lucide-react';
import { Button } from '../components/ui/button';
import { SegmentedControl } from '../components/ui/segmented';
import { PALETTES, getPalette, setPalette, type PaletteId } from '../lib/palette';
import { Page, PageHeader, Section } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { hydrateFromExtension } from '../lib/profileStorage';
import { EXTENSION_STATE_EVENT, getHostedState, type HostedState } from '../lib/extensionBridge';
import { InstallExtension } from '../components/InstallExtension';
import { useTheme } from '../components/ThemeProvider';
import { cn } from '../lib/utils';
import { usePublicConfig, usePushKey, useServerProfile, useTelegramStatus } from '../lib/saas/hooks';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../lib/push';
import { iosNotInstalled } from '../lib/install';
import { ApiError, saas } from '../lib/saas/client';
import { pushServerProfile } from '../lib/serverProfile';
import { BETA_FREE } from '../lib/beta';
import { useAuth } from '../context/AuthContext';
import { hasInstantAlerts, hasDigest } from '../lib/saas/plans';
import { SELFHOST } from '../lib/mode';
import { SelfhostSettings } from '../components/selfhost/SelfhostSettings';

/** Theme and palette. Shared by the hosted and the self-hosted Settings. */
function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const [palette, setPaletteState] = useState<PaletteId>(getPalette);
  return (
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
  );
}

function HostedSettings() {
  const toast = useToast();
  // undefined while checking, null when the extension does not answer.
  const [ext, setExt] = useState<HostedState | null | undefined>(undefined);
  const detected = ext === undefined ? null : ext !== null;
  const linked = ext?.mode === 'selfhost' || (ext?.mode === 'hosted' && !!ext.expiresAt);
  const [checking, setChecking] = useState(false);
  // Pings again once GET /v1/config names the extension id.
  const configuredId = usePublicConfig().data?.extension.id;
  const session = useAuth().session;

  const check = async () => {
    setChecking(true);
    const h = await getHostedState();
    setExt(h);
    const ok = h !== null;
    if (ok) await hydrateFromExtension();
    setChecking(false);
    return ok;
  };

  // The SPA does not scroll to #notifications on its own (Following links there).
  useEffect(() => { if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, []);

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

      <AppearanceSection />

      <NotificationsSection />

      <Section
        id="data"
        title="Your data"
        description={
          <>
            Your profile, search defaults, pipeline, match scores, drafts and saved answers are kept in your account, so every device you sign in on shows the same. Notes, drafts, saved answers and the profile are encrypted on our servers; we never sell any of it. The account also keeps your email{BETA_FREE ? '' : ', billing records'} and, where you add them, resume PDFs, saved documents, push subscriptions and your Telegram chat id; AI requests go to our AI service provider in the US. Up to 6,000 characters of the resume text are stored with the account profile and used only to compute the matching embedding (also sent to the embedding model provider), deletable by deleting the account. Deleting your account deletes all of it. The extension keeps its own copy on your computer until its next version.{' '}
            <Link to="/privacy" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Privacy policy</Link>
          </>
        }
      >
      </Section>


    </Page>
  );
}

function PushRow() {
  const toast = useToast();
  const supported = pushSupported();
  const { data } = usePushKey();
  const ios = iosNotInstalled();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supported || !data?.publicKey) return;
    currentSubscription().then((sub) => setOn(Boolean(sub) && Notification.permission === 'granted'), () => setOn(false));
  }, [supported, data?.publicKey]);

  if (!data?.publicKey) return null;
  if (!supported) {
    if (!ios) return null;
    return (
      <div className="mb-3 rounded-md border border-border bg-card p-3.5">
        <span className="block text-base font-medium text-foreground">Notifications on this device</span>
        <span className="mt-1 block text-sm text-muted-foreground">
          On iPhone or iPad, add CareerAgent to your Home Screen first (Share › Add to Home Screen), then open the installed app to turn on notifications.
        </span>
      </div>
    );
  }

  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';
  const toggle = async () => {
    if (!data.publicKey) return;
    setBusy(true);
    try {
      if (on) {
        await disablePush();
        setOn(false);
        toast('Device notifications turned off for this browser', 'success');
      } else {
        const permission = await enablePush(data.publicKey);
        setOn(permission === 'granted');
        if (permission === 'granted') toast('Device notifications turned on for this browser.', 'success');
        else toast(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser’s site settings.' : 'Notifications stay off until you allow them.', 'error');
      }
    } catch (e) {
      toast(`Could not change device notifications: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <label className="mb-3 flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
      <input
        type="checkbox"
        role="switch"
        checked={Boolean(on)}
        disabled={busy || on === null || (blocked && !on)}
        onChange={toggle}
        className="mt-0.5 size-4 accent-primary"
      />
      <span>
        <span className="block text-base font-medium text-foreground">Notifications on this device</span>
        <span className="block text-sm text-muted-foreground mt-1">
          {blocked && !on
            ? 'Notifications are blocked for this site. Allow them in your browser’s site settings, then come back.'
            : 'Receive alerts for announcements and new matching jobs in this browser or installed app. Each device is switched on separately.'}
        </span>
      </span>
    </label>
  );
}

function NotificationsSection() {
  const { session } = useAuth();
  // Self-hosted builds have no alerts.
  if (SELFHOST || !session) return null;
  // Instant alerts gate on the instant_alerts entitlement (Pro only).
  const hasAlerts = hasInstantAlerts(session);
  const isPlus = session.subscription?.plan === 'plus';
  return (
    <Section id="notifications" title="Notifications" description="Device notifications work in your browser or installed app. Telegram alerts (Pro) and the email digest are part of paid plans.">
      <PushRow />
      <TelegramRow hasAlerts={hasAlerts} isPlus={isPlus} />
      <DigestRow allowed={hasDigest(session)} />
    </Section>
  );
}

/** The match digest by email (profile.digest_enabled; off by default, the sender only emails users who turned it on). */
function DigestRow({ allowed }: { allowed: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const { data: sp, mutate } = useServerProfile();
  const on = sp?.profile?.digest_enabled === true;
  const toggle = async () => {
    setBusy(true);
    try {
      const profile = await pushServerProfile({ digest_enabled: !on });
      await mutate({ profile }, { revalidate: false });
      toast(on ? 'Email digest off' : 'Email digest on', 'success');
    } catch (e) {
      toast(`Could not change the email digest: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="mt-3 flex items-start gap-3 rounded-md border border-border bg-card p-3.5 cursor-pointer">
      <input type="checkbox" role="switch" checked={on} disabled={busy || !sp?.profile || !allowed} onChange={toggle} className="mt-0.5 size-4 accent-primary" />
      <span>
        <span className="block text-base font-medium text-foreground">Email digest</span>
        <span className="block text-sm text-muted-foreground mt-1">A weekly email of new matches at or above your minimum score. Every email has a one-click unsubscribe.</span>
        {!allowed && <span className="mt-1 block text-sm text-muted-foreground">Part of the paid plans. <Link to="/pricing" className="text-foreground underline underline-offset-4">See plans</Link></span>}
      </span>
    </label>
  );
}

const ProOnly = ({ what, isPlus }: { what: string; isPlus?: boolean }) => (
  <span className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
    <Lock className="size-3.5 shrink-0" aria-hidden="true" />
    {isPlus ? (
      <span>Upgrade to Pro for instant alerts. <Link to="/checkout?plan=pro" className="text-foreground underline underline-offset-4">Upgrade to Pro</Link></span>
    ) : (
      <span>{what} are part of Pro. <Link to="/pricing" className="text-foreground underline underline-offset-4">See Pro</Link></span>
    )}
  </span>
);

/**
 * Telegram alerts (POST /v1/telegram/link in the API): Connect opens the bot with a one-time code, the user taps
 * Start there, and this row polls until the API has the link. Hidden on an API without the routes or the bot.
 */
function TelegramRow({ hasAlerts, isPlus }: { hasAlerts: boolean; isPlus: boolean }) {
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
      if (tab) { tab.opener = null; tab.location.href = url; }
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
        <span className="block text-base font-medium text-foreground">Telegram alerts</span>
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
        {!hasAlerts && <ProOnly what="Telegram alerts" isPlus={isPlus} />}
      </span>
      {linked && !blocked ? (
        <span className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={sendTest} disabled={busy}>Send test alert</Button>
          <Button size="sm" variant="danger" onClick={disconnect} disabled={busy}>Disconnect</Button>
        </span>
      ) : (
        <Button size="sm" variant={hasAlerts ? 'primary' : 'secondary'} onClick={connect} disabled={!hasAlerts || busy}>
          {hasAlerts ? null : <Lock aria-hidden="true" />}
          {waiting ? 'Open Telegram again' : blocked ? 'Reconnect Telegram' : 'Connect'}
          {hasAlerts && <ExternalLink />}
        </Button>
      )}
    </div>
  );
}

/** Self-hosted: the local server's own settings (AI, boards, crawling, extension token), then appearance. No account, plan or billing. */
function SelfhostSettingsPage() {
  useEffect(() => { if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, []);
  return (
    <Page>
      <PageHeader title="Settings" description="Your CareerAgent runs on this machine. These settings stay here too." />
      <SelfhostSettings />
      <AppearanceSection />
      <Section id="data" title="Your data" description="Your profile, pipeline, drafts and resumes live in the database on this machine. They are not sent to CareerAgent. AI requests go only to the provider you chose above. The one thing that leaves is the weekly anonymous note described under Telemetry, which you can switch off." />
    </Page>
  );
}

export const Settings = SELFHOST ? SelfhostSettingsPage : HostedSettings;
