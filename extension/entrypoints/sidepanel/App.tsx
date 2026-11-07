import React, { useState, useEffect, useCallback } from 'react';
import { JobDetails, TrackedApplication, ExtensionView, ExtensionSettings, ApplicationStatus, CandidateProfile, StoredResume, CompanySignal, AutofillResult, FillReport, Connection } from '../../src/types';
import { getSettings, getProfile, getApplications, getResume, addApplication, updateApplicationStatus, deleteApplication, saveApplications, getTheme, getConnection, DEFAULT_SETTINGS, DEFAULT_PROFILE } from '../../src/lib/storage';
import { request, requestTab, BridgeError } from '../../src/lib/messages';
import { dueFollowUps } from '../../src/lib/followups';
import { isConnected, aiUnavailable } from '../../src/lib/backend';
import { Button } from '../../src/components/ui';
import { Header } from '../../src/components/Header';
import { BottomTabs } from '../../src/components/BottomTabs';
import { JobView } from '../../src/components/JobView';
import { PipelineView } from '../../src/components/PipelineView';
import { SettingsView } from '../../src/components/SettingsView';

const ALL_SITES = ['https://*/*', 'http://*/*'];

export const App: React.FC = () => {
  const [view, setView] = useState<ExtensionView>('job');
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [connection, setConnection] = useState<Connection>({ mode: 'none' });
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_PROFILE);
  const [resume, setResume] = useState<StoredResume | null>(null);
  const [apps, setApps] = useState<TrackedApplication[]>([]);
  const [job, setJob] = useState<JobDetails | null>(null);
  const [tabId, setTabId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(true);
  // The panel cannot read this tab (no site access yet): offer the one-time "Allow on all sites".
  const [needsAccess, setNeedsAccess] = useState(false);
  const [skills, setSkills] = useState<{ matched: string[]; missing: string[] } | null>(null);
  const [signal, setSignal] = useState<CompanySignal | null>(null);
  // Required questions the last autofill left empty, kept only to answer the one-time "Help improve autofill?" question.
  const [pendingReports, setPendingReports] = useState<NonNullable<AutofillResult['fieldReports']>>([]);
  const [autofill, setAutofill] = useState<{ busy: boolean; message: string | null; tone: 'success' | 'error' | 'idle'; report?: FillReport; aiRequests?: number }>({ busy: false, message: null, tone: 'idle' });

  // Theme follows the stored preference, else the system, like the dashboard.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (t: 'light' | 'dark' | null) => document.documentElement.classList.toggle('dark', (t ?? (mq.matches ? 'dark' : 'light')) === 'dark');
    getTheme().then(apply);
    const onChange = () => getTheme().then(apply);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const allowSites = async () => {
    // Must run straight from the click. Chrome asks once; the answer is kept.
    if (await chrome.permissions.request({ origins: ALL_SITES }).catch(() => false)) scan();
  };

  const refreshApps = useCallback(async () => setApps(await getApplications()), []);

  useEffect(() => {
    (async () => {
      const [s, p, a, r, c] = await Promise.all([getSettings(), getProfile(), getApplications(), getResume(), getConnection()]);
      setSettings(s);
      setConnection(c);
      setProfile(p);
      setApps(a);
      setResume(r);
    })();
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'careeragent_applications' in changes) refreshApps();
      if (area === 'local' && 'careeragent_connection' in changes) getConnection().then(setConnection);
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, [refreshApps]);

  // Read the active tab once the profile is known (skills match needs it).
  const scan = useCallback(async () => {
    setScanning(true);
    setAutofill({ busy: false, message: null, tone: 'idle' });
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const granted = await chrome.permissions.contains({ origins: ALL_SITES }).catch(() => false);
      setNeedsAccess(false);
      // Without site access the browser hides the tab's URL, and activeTab ends when the page navigates.
      if (!tab?.id || (!tab.url && !granted) ) {
        setJob(null);
        setNeedsAccess(!granted);
        return;
      }
      if (!tab.url || /^(chrome|edge|about|chrome-extension):/.test(tab.url)) {
        setJob(null);
        return;
      }
      setTabId(tab.id);
      const res = await requestTab<JobDetails | null>(tab.id, { type: 'EXTRACT_JOB_DETAILS' });
      if (!res && !granted) setNeedsAccess(true);
      // Any readable page can be autofilled: when no posting is recognised, the tab's own title and site stand in.
      const detected = res?.ok ? res.data ?? { title: tab.title || tab.url, company: new URL(tab.url).hostname.replace(/^www\./, ''), location: '', url: tab.url, atsType: 'generic' as const, unrecognised: true } : null;
      setJob(detected);
      if (detected) {
        const currentProfile = await getProfile();
        if (currentProfile.skills?.length) {
          const m = await requestTab<{ matched: string[]; missing: string[] }>(tab.id, { type: 'MATCH_SKILLS', skills: currentProfile.skills });
          setSkills(m?.ok ? m.data : null);
        } else setSkills(null);
        request<CompanySignal | null>({ type: 'COMPANY_SIGNAL', company: detected.company }, 5000).then(setSignal).catch(() => setSignal(null));
      } else {
        setSkills(null);
        setSignal(null);
      }
    } catch {
      setJob(null);
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    scan();
    // The panel stays open across tabs and navigations: read the page again when either changes.
    const again = (_id: number, info?: { status?: string }) => { if (!info || info.status === 'complete') scan(); };
    chrome.tabs.onActivated.addListener(again as () => void);
    chrome.tabs.onUpdated.addListener(again);
    return () => { chrome.tabs.onActivated.removeListener(again as () => void); chrome.tabs.onUpdated.removeListener(again); };
  }, [scan]);

  const tracked = job ? apps.find((a) => (job.url && a.url === job.url) || (a.company.toLowerCase() === job.company.toLowerCase() && a.title.toLowerCase() === job.title.toLowerCase())) ?? null : null;

  const save = async () => {
    if (!job) return;
    await addApplication({ title: job.title, company: job.company, location: job.location, url: job.url, atsProvider: job.atsType, status: 'SAVED', followUpDays: settings.followUpDays });
    await refreshApps();
  };

  const setStatus = async (id: string, status: ApplicationStatus) => {
    await updateApplicationStatus(id, status);
    await refreshApps();
  };

  const followedUp = async (id: string) => {
    const all = await getApplications();
    const now = new Date();
    await saveApplications(all.map((a) => (a.id === id ? { ...a, followedUp: true, followUpDate: new Date(now.getTime() + 4 * 86_400_000).toISOString(), updatedAt: now.toISOString() } : a)));
    await refreshApps();
  };

  const remove = async (id: string) => {
    await deleteApplication(id);
    await refreshApps();
  };

  const runAutofill = async () => {
    if (!tabId) return;
    setAutofill({ busy: true, message: null, tone: 'idle' });
    try {
      const r = await request<AutofillResult & { tracked?: boolean }>({ type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }, 30_000);
      setAutofill({ busy: false, message: r.success ? `${r.message}${r.tracked ? ' Added to your pipeline as Applied.' : ''}` : r.message, tone: r.success ? 'success' : 'error', report: r.report, aiRequests: r.aiRequests ?? 0 });
      setPendingReports(r.fieldReports ?? []);
      if (r.tracked) await refreshApps();
    } catch (e: unknown) {
      setAutofill({ busy: false, message: e instanceof BridgeError ? e.message : 'Autofill failed. Reload the page and try again.', tone: 'error' });
    }
  };

  const answerReports = async (enable: boolean) => {
    try {
      await request({ type: 'SEND_FIELD_REPORTS', reports: enable ? pendingReports : [], enable }, 10_000);
      setSettings((s) => ({ ...s, shareFieldReports: enable }));
    } catch {
      // not saved: asked again next time
    }
    setPendingReports([]);
  };

  const dueCount = dueFollowUps(apps).length;

  return (
    <div className="flex h-screen w-full flex-col bg-background text-foreground">
      <Header connection={connection} onOpenSettings={() => setView('settings')} />
      <main className="flex-1 overflow-y-auto overscroll-contain p-3.5">
        {view === 'job' && pendingReports.length > 0 && settings.shareFieldReports !== false && isConnected(connection) && (
          <div role="region" aria-label="Help improve autofill" className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5">
            <p className="text-[11px] text-muted-foreground">
              Fields autofill missed are reported to CareerAgent (question text and field type, never your answers, profile or resume) to improve autofill.
            </p>
            <Button size="sm" onClick={() => answerReports(false)}>Turn off</Button>
          </div>
        )}
        {view === 'job' && (
          <JobView
            job={job}
            loading={scanning}
            needsAccess={needsAccess}
            onAllowSites={allowSites}
            onRescan={scan}
            tracked={tracked}
            onSave={save}
            onStatusChange={(s) => (tracked ? setStatus(tracked.id, s) : Promise.resolve())}
            onAutofill={runAutofill}
            autofill={autofill}
            skills={skills}
            signal={signal}
            aiReady={isConnected(connection) && !aiUnavailable(connection)}
            signedInAs={isConnected(connection) ? connection.email || 'your account' : null}
            onOpenSettings={() => setView('settings')}
          />
        )}
        {view === 'pipeline' && <PipelineView apps={apps} profile={profile} onStatusChange={setStatus} onFollowedUp={followedUp} onDelete={remove} />}
        {view === 'settings' && <SettingsView settings={settings} connection={connection} onSettingsSaved={setSettings} onConnectionChanged={setConnection} />}
      </main>
      <BottomTabs view={view} onChange={setView} pipelineCount={dueCount} />
    </div>
  );
};
