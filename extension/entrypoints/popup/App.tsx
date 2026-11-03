import React, { useState, useEffect, useCallback } from 'react';
import { JobDetails, TrackedApplication, ExtensionView, ExtensionSettings, ApplicationStatus, CandidateProfile, StoredResume, CompanySignal, AutofillResult, FillReport, Connection } from '../../src/types';
import { getSettings, getProfile, getApplications, getResume, addApplication, updateApplicationStatus, deleteApplication, saveApplications, getTheme, getConnection, getByok, DEFAULT_SETTINGS, DEFAULT_PROFILE } from '../../src/lib/storage';
import { request, requestTab, BridgeError } from '../../src/lib/messages';
import { dueFollowUps } from '../../src/lib/followups';
import { isConnected, aiUnavailable } from '../../src/lib/backend';
import { Button } from '../../src/components/ui';
import { Header } from '../../src/components/Header';
import { BottomTabs } from '../../src/components/BottomTabs';
import { JobView } from '../../src/components/JobView';
import { PipelineView } from '../../src/components/PipelineView';
import { ProfileView } from '../../src/components/ProfileView';
import { SettingsView } from '../../src/components/SettingsView';

export const App: React.FC = () => {
  const [view, setView] = useState<ExtensionView>('job');
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [connection, setConnection] = useState<Connection>({ mode: 'none' });
  const [ownKey, setOwnKey] = useState(false);
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_PROFILE);
  const [resume, setResume] = useState<StoredResume | null>(null);
  const [apps, setApps] = useState<TrackedApplication[]>([]);
  const [job, setJob] = useState<JobDetails | null>(null);
  const [tabId, setTabId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(true);
  const [skills, setSkills] = useState<{ matched: string[]; missing: string[] } | null>(null);
  const [signal, setSignal] = useState<CompanySignal | null>(null);
  // Required questions the last autofill left empty, kept only to answer the one-time "Help improve autofill?" question.
  const [pendingReports, setPendingReports] = useState<NonNullable<AutofillResult['fieldReports']>>([]);
  const [autofill, setAutofill] = useState<{ busy: boolean; message: string | null; tone: 'success' | 'error' | 'idle'; report?: FillReport }>({ busy: false, message: null, tone: 'idle' });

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
      const [s, p, a, r, c, b] = await Promise.all([getSettings(), getProfile(), getApplications(), getResume(), getConnection(), getByok()]);
      setSettings(s);
      setConnection(c);
      setOwnKey(!!b.geminiKey);
      setProfile(p);
      setApps(a);
      setResume(r);
    })();
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'careeragent_applications' in changes) refreshApps();
      if (area === 'local' && 'careeragent_connection' in changes) getConnection().then(setConnection);
      if (area === 'local' && 'careeragent_byok' in changes) getByok().then((b) => setOwnKey(!!b.geminiKey));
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
      if (!tab?.id || !tab.url || /^(chrome|edge|about|chrome-extension):/.test(tab.url)) {
        setJob(null);
        return;
      }
      setTabId(tab.id);
      const res = await requestTab<JobDetails | null>(tab.id, { type: 'EXTRACT_JOB_DETAILS' });
      const detected = res?.ok ? res.data : null;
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
      setAutofill({ busy: false, message: r.success ? `${r.message}${r.tracked ? ' Added to your pipeline as Applied.' : ''}` : r.message, tone: r.success ? 'success' : 'error', report: r.report });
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
    <div className="flex h-[560px] w-[380px] flex-col bg-background text-foreground">
      <Header connection={connection} ownKey={ownKey} onOpenSettings={() => setView('settings')} />
      <main className="flex-1 overflow-y-auto overscroll-contain p-3.5">
        {view === 'job' && pendingReports.length > 0 && settings.shareFieldReports === undefined && isConnected(connection) && (
          <div role="region" aria-label="Help improve autofill" className="mb-3 space-y-2 rounded-lg border border-border bg-card p-3">
            <p className="text-xs font-medium text-foreground">Help improve autofill?</p>
            <p className="text-[11px] text-muted-foreground">
              {pendingReports.length} required {pendingReports.length === 1 ? 'question was' : 'questions were'} left empty. Send which ones (the question text, the kind of field and the site address without ids) so the rules can be fixed. Never your answers, profile or resume. You can change this in Settings.
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" onClick={() => answerReports(true)}>Share</Button>
              <Button size="sm" onClick={() => answerReports(false)}>No thanks</Button>
            </div>
          </div>
        )}
        {view === 'job' && (
          <JobView
            job={job}
            loading={scanning}
            onRescan={scan}
            tracked={tracked}
            onSave={save}
            onStatusChange={(s) => (tracked ? setStatus(tracked.id, s) : Promise.resolve())}
            onAutofill={runAutofill}
            autofill={autofill}
            skills={skills}
            signal={signal}
            aiReady={ownKey || (isConnected(connection) && !aiUnavailable(connection))}
            signedInAs={isConnected(connection) ? connection.email || 'your account' : null}
            onOpenSettings={() => setView('settings')}
          />
        )}
        {view === 'pipeline' && <PipelineView apps={apps} profile={profile} onStatusChange={setStatus} onFollowedUp={followedUp} onDelete={remove} />}
        {view === 'profile' && <ProfileView profile={profile} resume={resume} onChanged={setProfile} onResumeChanged={setResume} />}
        {view === 'settings' && <SettingsView settings={settings} connection={connection} onSettingsSaved={setSettings} onConnectionChanged={setConnection} onBack={() => setView('job')} />}
      </main>
      <BottomTabs view={view} onChange={setView} pipelineCount={dueCount} />
    </div>
  );
};
