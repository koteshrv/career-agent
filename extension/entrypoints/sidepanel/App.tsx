import React, { useState, useEffect, useCallback } from 'react';
import { JobDetails, TrackedApplication, ExtensionView, ExtensionSettings, ApplicationStatus, CandidateProfile, StoredResume, CompanySignal, AutofillResult, FillReport, Connection } from '../../src/types';
import { getSettings, getProfile, getApplications, getResume, addApplication, updateApplicationStatus, deleteApplication, saveApplications, getTheme, getConnection, getModeConfig, DEFAULT_SETTINGS, DEFAULT_PROFILE } from '../../src/lib/storage';
import { request, requestTab, formFrame, BridgeError } from '../../src/lib/messages';
import { scanJob } from '../../src/lib/jobscan';
import { dueFollowUps } from '../../src/lib/followups';
import { viewOf, DEFAULT_MODE_CONFIG, type ModeConfig } from '../../src/lib/mode';
import { Button } from '../../src/components/ui';
import { Header } from '../../src/components/Header';
import { BottomTabs } from '../../src/components/BottomTabs';
import { JobView } from '../../src/components/JobView';
import { PipelineView } from '../../src/components/PipelineView';
import { SettingsView } from '../../src/components/SettingsView';

type Autofill = { busy: boolean; message: string | null; tone: 'success' | 'error' | 'idle'; report?: FillReport; aiRequests?: number };
type Snap = { url: string; job: JobDetails | null; skills: { matched: string[]; missing: string[] } | null; signal: CompanySignal | null; autofill: Autofill };
const IDLE: Autofill = { busy: false, message: null, tone: 'idle' };

export const App: React.FC = () => {
  // What the panel showed per tab, so switching tabs and back keeps the job, the score and the autofill result.
  const snaps = React.useRef(new Map<number, Snap>());
  const scanSeq = React.useRef(0);
  const activeTab = React.useRef<number | null>(null);
  const [view, setView] = useState<ExtensionView>('job');
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [connection, setConnection] = useState<Connection>({ mode: 'none' });
  const [modeConfig, setModeConfig] = useState<ModeConfig>(DEFAULT_MODE_CONFIG);
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_PROFILE);
  const [resume, setResume] = useState<StoredResume | null>(null);
  const [apps, setApps] = useState<TrackedApplication[]>([]);
  const [job, setJob] = useState<JobDetails | null>(null);
  const [tabId, setTabId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(true);
  const [skills, setSkills] = useState<{ matched: string[]; missing: string[] } | null>(null);
  const [signal, setSignal] = useState<CompanySignal | null>(null);
  const [autofill, setAutofill] = useState<Autofill>(IDLE);
  const patchSnap = (id: number, p: Partial<Snap>) => { const s = snaps.current.get(id); if (s) snaps.current.set(id, { ...s, ...p }); };

  // Theme follows the stored preference, else the system, like the dashboard.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (t: 'light' | 'dark' | null) => document.documentElement.classList.toggle('dark', (t ?? (mq.matches ? 'dark' : 'light')) === 'dark');
    getTheme().then(apply);
    const onChange = () => getTheme().then(apply);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const refreshApps = useCallback(async () => setApps(await getApplications()), []);

  useEffect(() => {
    (async () => {
      const [s, p, a, r, c, m] = await Promise.all([getSettings(), getProfile(), getApplications(), getResume(), getConnection(), getModeConfig()]);
      setSettings(s);
      setModeConfig(m);
      setConnection(c);
      setProfile(p);
      setApps(a);
      setResume(r);
    })();
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'careeragent_applications' in changes) refreshApps();
      if (area === 'local' && 'careeragent_connection' in changes) getConnection().then(setConnection);
      if (area === 'local' && 'careeragent_mode' in changes) getModeConfig().then(setModeConfig);
      if (area === 'local' && 'careeragent_profile' in changes) getProfile().then(setProfile);
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, [refreshApps]);

  // Read the active tab once the profile is known (skills match needs it).
  const scan = useCallback(async (force = false) => {
    const mine = ++scanSeq.current;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || /^(chrome|edge|about|chrome-extension):/.test(tab.url)) {
        activeTab.current = null;
        setJob(null); setSkills(null); setSignal(null); setAutofill(IDLE);
        return;
      }
      const id = tab.id;
      activeTab.current = id;
      setTabId(id);
      const snap = snaps.current.get(id);
      if (snap && snap.url === tab.url && !force) {
        setJob(snap.job); setSkills(snap.skills); setSignal(snap.signal); setAutofill(snap.autofill);
        return;
      }
      setScanning(true);
      setAutofill(snap && snap.url === tab.url ? snap.autofill : IDLE);
      // Every frame is asked (company pages embed the application form), so the same page always gives the same job.
      const found = await scanJob(id, tab.url);
      // Any readable page can be autofilled: when no posting is recognised, the tab's own title and site stand in.
      const detected = found ?? { title: tab.title || tab.url, company: new URL(tab.url).hostname.replace(/^www\./, ''), location: '', url: tab.url, atsType: 'generic' as const, unrecognised: true };
      let sk: Snap['skills'] = null;
      const currentProfile = await getProfile();
      if (currentProfile.skills?.length) {
        const m = await requestTab<{ matched: string[]; missing: string[] }>(id, { type: 'MATCH_SKILLS', skills: currentProfile.skills }, (await formFrame(id)) ?? undefined);
        sk = m?.ok ? m.data : null;
      }
      if (mine !== scanSeq.current) return; // a newer read has started (another tab, or the same tab after a navigation)
      const next: Snap = { url: tab.url, job: detected, skills: sk, signal: null, autofill: snap && snap.url === tab.url ? snap.autofill : IDLE };
      snaps.current.set(id, next);
      if (activeTab.current !== id) return; // the user moved on while this tab was read; its result waits in the cache
      setJob(detected); setSkills(sk); setSignal(null);
      request<CompanySignal | null>({ type: 'COMPANY_SIGNAL', company: detected.company }, 5000)
        .then((s) => { patchSnap(id, { signal: s }); if (activeTab.current === id) setSignal(s); })
        .catch(() => {});
    } catch {
      setJob(null);
    } finally {
      if (mine === scanSeq.current) setScanning(false);
    }
  }, []);

  useEffect(() => {
    scan();
    // The panel stays open across tabs and navigations: read the page again when either changes.
    // Full loads, and single-page sites that change the address without loading (the dashboard, company career pages).
    // A short wait lets the page draw the new posting before it is read.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(timer); timer = setTimeout(() => scan(), 500); };
    const onUpdated = (_id: number, info: { status?: string; url?: string }, tab?: { active?: boolean }) => {
      if (tab?.active !== false && (info.status === 'complete' || info.url)) later();
    };
    chrome.tabs.onActivated.addListener(later);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => { clearTimeout(timer); chrome.tabs.onActivated.removeListener(later); chrome.tabs.onUpdated.removeListener(onUpdated); };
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
    const id = tabId;
    if (!id) return;
    // The result belongs to the tab that started the run, wherever the user is when it finishes.
    const put = (a: Autofill) => { patchSnap(id, { autofill: a }); if (activeTab.current === id) setAutofill(a); };
    put({ busy: true, message: null, tone: 'idle' });
    try {
      const r = await request<AutofillResult & { tracked?: boolean }>({ type: 'RUN_AUTOFILL_ON_ACTIVE_TAB' }, 30_000);
      put({ busy: false, message: r.success ? `${r.message}${r.tracked ? ' Added to your pipeline as Applied.' : ''}` : r.message, tone: r.success ? 'success' : 'error', report: r.report, aiRequests: r.aiRequests ?? 0 });
      if (r.tracked) await refreshApps();
    } catch (e: unknown) {
      put({ busy: false, message: e instanceof BridgeError ? e.message : 'Autofill failed. Reload the page and try again.', tone: 'error' });
    }
  };

  const dueCount = dueFollowUps(apps).length;
  const modeView = viewOf(modeConfig, connection);

  return (
    <div className="flex h-screen w-full flex-col bg-background text-foreground">
      <Header view={modeView} onOpenSettings={() => setView('settings')} />
      <main className="flex-1 overflow-y-auto overscroll-contain p-3.5">
        {view === 'job' && (
          <JobView
            job={job}
            loading={scanning}
            onRescan={() => scan(true)}
            tracked={tracked}
            onSave={save}
            onRemove={() => (tracked ? remove(tracked.id) : Promise.resolve())}
            onStatusChange={(s) => (tracked ? setStatus(tracked.id, s) : Promise.resolve())}
            onAutofill={runAutofill}
            autofill={autofill}
            skills={skills}
            signal={signal}
            view={modeView}
            onOpenSettings={() => setView('settings')}
          />
        )}
        {view === 'pipeline' && <PipelineView apps={apps} profile={profile} onStatusChange={setStatus} onFollowedUp={followedUp} onDelete={remove} />}
        {view === 'settings' && <SettingsView settings={settings} connection={connection} modeConfig={modeConfig} onModeChanged={setModeConfig} onSettingsSaved={setSettings} onConnectionChanged={setConnection} />}
      </main>
      <BottomTabs view={view} onChange={setView} pipelineCount={dueCount} />
    </div>
  );
};
