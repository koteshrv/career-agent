/**
 * Selfhosted first run: an AI provider, then the resume (both required; the backend reads the resume with that
 * provider and refuses intake without one), then which companies to sync, then optional Telegram alerts.
 * OnboardingGate sends a signed-in user here until GET /api/onboarding/me says all three are done.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Play, Upload, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { get, put, runSync, changedFields } from '../../lib/selfhosted/client';
import { saveSearchDefaultsToBackend } from '../../lib/selfhosted/searchDefaults';
import { readSearchDefaults, terms, writeSearchDefaults } from '../../lib/jobQuery';
import { uploadResumeToBackend } from '../../lib/selfhosted/resume';
import { AiSettings } from '../../components/selfhosted/AiSettings';
import { TelegramFields, type AlertFields } from '../../components/selfhosted/AlertSettings';
import { PortalPicker } from '../../components/selfhosted/PortalPicker';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { IconButton } from '../../components/ui/icon-button';
import { Input } from '../../components/ui/field';
import { useToast } from '../../components/ui/toast';
import { cn } from '../../lib/utils';

interface OnboardingStatus { onboarding_completed: boolean; has_resume: boolean; has_ai_key: boolean }
const needsOnboarding = (me: OnboardingStatus) => !me.onboarding_completed || !me.has_resume || !me.has_ai_key;
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One check per page load; the wizard clears it when it finishes.
let checked = false;

/** Redirects to /welcome while onboarding is incomplete. Renders nothing. */
export function OnboardingGate() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (!session || checked || pathname === '/welcome' || pathname === '/signin') return;
    checked = true;
    // An older backend without the endpoint just skips the wizard.
    get<OnboardingStatus>('/api/onboarding/me')
      .then((me) => needsOnboarding(me) && navigate('/welcome', { replace: true }))
      .catch(() => undefined);
  }, [session, pathname, navigate]);
  return null;
}

/** Editable list of terms: remove with the x, add with Enter or a comma. */
function ChipList({ label, values, onChange, placeholder }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const next = terms(draft).filter((t) => !values.includes(t));
    if (next.length) onChange([...values, ...next]);
    setDraft('');
  };
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-foreground">{label}</p>
      {values.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label={label}>
          {values.map((v) => (
            <li key={v} className="inline-flex h-7 items-center gap-1 rounded-sm bg-muted pl-2.5 pr-1 text-sm font-medium text-foreground">
              {v}
              <IconButton label={`Remove ${v}`} size="sm" className="h-5 w-5" onClick={() => onChange(values.filter((x) => x !== v))}>
                <X className="size-3.5" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        placeholder={placeholder}
        aria-label={`Add to ${label}`}
      />
    </div>
  );
}

type Step = 'ai' | 'resume' | 'companies' | 'alerts' | 'done';
const STEPS: Array<[Step, string]> = [['ai', 'AI provider'], ['resume', 'Resume'], ['companies', 'Companies'], ['alerts', 'Alerts (optional)'], ['done', 'Done']];

export function Welcome() {
  const toast = useToast();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('ai');
  const [hasResume, setHasResume] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const initial = readSearchDefaults();
  const [roles, setRoles] = useState(terms(initial.roles));
  const [locations, setLocations] = useState(terms(initial.location));
  const [excludes, setExcludes] = useState(terms(initial.excludes));
  const [keywords, setKeywords] = useState(initial.keywords);
  const [alerts, setAlerts] = useState<AlertFields | null>(null);
  const [alertsLoaded, setAlertsLoaded] = useState<AlertFields>({});

  // Resume where the user left off: skip what the backend already has.
  useEffect(() => {
    get<OnboardingStatus>('/api/onboarding/me')
      .then((me) => {
        setHasResume(me.has_resume);
        if (me.has_ai_key) setStep(me.has_resume ? 'companies' : 'resume');
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (step === 'alerts' && !alerts) get<AlertFields>('/api/settings').then((s) => { setAlerts(s); setAlertsLoaded(s); }).catch((e) => toast(say(e), 'error'));
  }, [step, alerts, toast]);

  // The two required steps are done by now; the backend stops sending users here.
  const finish = () => {
    checked = true;
    setStep('done');
    put('/api/settings', { onboarding_completed: true }).catch((e) => toast(say(e), 'error'));
  };

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileName(file.name);
    setBusy(true);
    try {
      const res = await uploadResumeToBackend(file);
      const p = res.profile ?? {};
      setRoles(p.target_roles ?? []);
      setLocations(p.locations ?? []);
      setExcludes(p.excludes ?? []);
      setKeywords((p.keywords ?? []).join(', '));
      setHasResume(true);
      if (res.warning) toast(res.warning, 'error');
    } catch (err) {
      toast(say(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveDefaults = async () => {
    setBusy(true);
    try {
      const d = { roles: roles.join(', '), keywords, excludes: excludes.join(', '), location: locations.join(', ') };
      await saveSearchDefaultsToBackend(d);
      writeSearchDefaults(d);
      setStep('companies');
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const afterAlerts = async () => {
    if (alerts) {
      const patch = changedFields(alertsLoaded, alerts);
      if (Object.keys(patch).length) {
        try {
          await put('/api/settings', patch);
        } catch (e) {
          return toast(say(e), 'error');
        }
      }
    }
    finish();
  };

  const firstSync = async () => {
    setBusy(true);
    try {
      await runSync();
      toast('First sync started', 'success');
      navigate('/settings/activity');
    } catch (e) {
      toast(say(e), 'error');
      setBusy(false);
    }
  };

  const at = STEPS.findIndex(([s]) => s === step);

  return (
    <Page>
      <PageHeader title="Set up CareerAgent" description="Two things are required: an AI provider, then your resume, which that provider reads. Pick companies next (a sensible set is preselected); Telegram alerts are optional." />

      <ol className="mb-6 flex flex-wrap gap-2 text-sm" aria-label="Setup steps">
        {STEPS.map(([s, label], i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={cn('inline-flex h-7 items-center gap-1.5 rounded-full px-3 font-medium', s === step ? 'bg-foreground text-background' : i < at ? 'bg-tint-green text-foreground' : 'bg-muted text-muted-foreground')}
          >
            {i < at && <Check className="size-3.5" />}
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {step === 'resume' && (
        <Section id="resume" title="Your resume" description="A PDF, .tex, .txt or .md file. The backend keeps it for tailored resumes and cover letters, and your AI proposes what to search for. Edit the proposals below." panel>
          <div className="space-y-5">
            <label className={cn('flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-8 text-center transition-colors', busy ? 'border-primary/50 bg-primary-soft/60' : 'border-border-strong bg-card hover:bg-muted')}>
              <Upload className="size-7 text-muted-foreground" />
              <span className="text-base font-medium text-foreground">{busy ? 'Reading your resume' : fileName || (hasResume ? 'Resume on file. Upload another to replace the proposals' : 'Choose a resume')}</span>
              <span className="text-sm text-muted-foreground">{busy ? 'This usually takes 15 to 45 seconds.' : '.pdf, .tex, .txt or .md'}</span>
              <input type="file" accept=".pdf,.tex,.txt,.md" onChange={upload} disabled={busy} className="sr-only" />
            </label>
            <ChipList label="Target roles" values={roles} onChange={setRoles} placeholder="Backend Engineer" />
            <ChipList label="Locations" values={locations} onChange={setLocations} placeholder="Remote, Bengaluru" />
            <ChipList label="Exclude" values={excludes} onChange={setExcludes} placeholder="Intern, Sales" />
            <div className="flex justify-between">
              <Button onClick={() => setStep('ai')} disabled={busy}>
                <ArrowLeft />
                Back
              </Button>
              <Button variant="primary" onClick={saveDefaults} disabled={busy || !hasResume}>
                Save and continue
                <ArrowRight />
              </Button>
            </div>
          </div>
        </Section>
      )}

      {step === 'ai' && <AiSettings onContinue={() => setStep('resume')} />}

      {step === 'companies' && (
        <Section id="companies" title="Choose companies" description="Which employers' career sites each sync reads. Start from a preset, search for the ones you want, or keep the preselected set. You can change this any time under Companies." panel>
          <PortalPicker />
          <div className="mt-5 flex justify-between">
            <Button onClick={() => setStep('resume')}>
              <ArrowLeft />
              Back
            </Button>
            <Button variant="primary" onClick={() => setStep('alerts')}>
              Continue
              <ArrowRight />
            </Button>
          </div>
        </Section>
      )}

      {step === 'alerts' && (
        <Section id="alerts" title="Telegram alerts" description="Optional. Get a message when a new posting scores above your threshold. You can set this up later in Settings." panel>
          {alerts ? (
            <TelegramFields s={alerts} set={(patch) => setAlerts((a) => (a ? { ...a, ...patch } : a))} loaded={alertsLoaded} onSaved={() => setAlertsLoaded(alerts)} />
          ) : (
            <p className="text-sm text-muted-foreground">Loading</p>
          )}
          <div className="mt-5 flex justify-between">
            <Button onClick={() => setStep('companies')}>
              <ArrowLeft />
              Back
            </Button>
            <div className="flex gap-2">
              <Button onClick={finish}>Skip</Button>
              <Button variant="primary" onClick={afterAlerts}>
                Save and continue
                <ArrowRight />
              </Button>
            </div>
          </div>
        </Section>
      )}

      {step === 'done' && (
        <Section id="done" title="You are set" panel>
          <p className="text-base text-foreground max-w-prose">
            CareerAgent scans your employers on the schedule in Settings (every 12 hours unless you change it), scores new postings against your resume, and alerts you on Telegram when one clears your threshold.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="primary" onClick={firstSync} disabled={busy}>
              <Play />
              {busy ? 'Starting' : 'Run first sync now'}
            </Button>
            <Button onClick={() => navigate('/jobs')}>Go to jobs</Button>
          </div>
        </Section>
      )}
    </Page>
  );
}
