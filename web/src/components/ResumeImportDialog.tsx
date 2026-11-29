import { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Upload, FileText, CheckCircle2 } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { useToast } from './ui/toast';
import type { ResumeImport } from '../lib/extensionBridge';
import { getStoredProfile, saveStoredProfile, setSearchDefaults } from '../lib/profileStorage';
import { addLog } from '../lib/logger';
import type { CandidateProfile } from '../types/profile';
import { AiWorking } from './AiWorking';
import { cn } from '../lib/utils';
import { aiError, importResumeText } from '../lib/saas/ai';
import { UpgradeDialog } from './billing/UpgradeDialog';
import { useAuth } from '../context/AuthContext';
import { pushServerProfile } from '../lib/serverProfile';
import { readResumeText } from '../lib/resumeText';
import { ApiError } from '../lib/saas/client';
import { storeBase } from '../lib/resumeBases';
import { headlineTitle, stripPlace } from '../lib/onboarding';
import { useResumes } from '../lib/saas/hooks';
import { limitInfo } from '../lib/saas/limits';
import { BETA_FREE } from '../lib/beta';
import { SELFHOST } from '../lib/mode';

const SCALAR_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'location', 'linkedinUrl', 'githubUrl', 'portfolioUrl', 'headline', 'summary', 'resumeText'] as const;

/** Fills empty fields by default; with overwrite, incoming values win wherever they exist. */
export function mergeProfile(current: CandidateProfile, rawIncoming: ResumeImport['profile'], overwrite: boolean): CandidateProfile {
  // A personal site the AI put under GitHub ("hari.dev") belongs in Website; only a github.com link stays a GitHub link.
  const incoming = { ...rawIncoming };
  const gh = incoming.githubUrl?.trim();
  if (gh && !/github\.com/i.test(gh)) {
    if (!incoming.portfolioUrl?.trim()) incoming.portfolioUrl = gh;
    incoming.githubUrl = '';
  }
  const next: CandidateProfile = { ...current };
  for (const f of SCALAR_FIELDS) {
    const v = incoming[f];
    if (typeof v === 'string' && v.trim() && (overwrite || !current[f])) next[f] = v;
  }
  const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));
  if (incoming.skills?.length) next.skills = overwrite ? incoming.skills : union(current.skills, incoming.skills);
  if (incoming.keyAccomplishments?.length) next.keyAccomplishments = overwrite ? incoming.keyAccomplishments : union(current.keyAccomplishments, incoming.keyAccomplishments);
  if (incoming.experiences?.length && (overwrite || current.experiences.length === 0)) next.experiences = incoming.experiences;
  if (incoming.education?.length && (overwrite || current.education.length === 0)) next.education = incoming.education;
  // Job-search facts the import reads off the resume (an older API leaves them out).
  const unset = (v: unknown) => v === undefined || v === null || v === '';
  for (const f of ['totalExperienceYears', 'noticePeriodDays', 'expectedCtcLpa', 'graduationYear'] as const) {
    const v = incoming[f];
    if (!unset(v) && (overwrite || unset(current[f]))) (next as unknown as Record<string, unknown>)[f] = v;
  }
  // The resume states one current CTC; the profile splits it into fixed and variable, so it lands in fixed.
  const ctc = incoming.currentCtcLpa;
  if (typeof ctc === 'number' && (overwrite || (unset(current.currentCtcFixedLpa) && unset(current.currentCtcVariableLpa)))) {
    next.currentCtcFixedLpa = ctc;
    if (overwrite) next.currentCtcVariableLpa = null;
  }
  return next;
}

/**
 * The server returns profile fields only, so the search defaults are proposed from them (the user
 * reviews and can untick them before anything is saved).
 */
const filtersFrom = (p: ResumeImport['profile']) => ({
  // A headline like "Platform Engineer | Azure · Kubernetes" is a title plus skills: only the title is a role.
  roles: (p.targetRoles?.length ? p.targetRoles : [headlineTitle(p.headline)]).map((r) => stripPlace(r, p.location)).filter(Boolean).join(', '),
  keywords: (p.skills ?? []).slice(0, 8).join(', '),
  excludes: '',
  location: p.location?.trim() || '',
});

/** startOpen: App mounts this lazily on the open event, which has already fired by the time the chunk is here. */
export function ResumeImportDialog({ startOpen = false }: { startOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Which step is running while busy: the file is read in this browser, then the AI extracts the fields.
  const [stage, setStage] = useState<'reading' | 'ai'>('reading');
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResumeImport | null>(null);
  const [applyProfile, setApplyProfile] = useState(true);
  const [applyFilters, setApplyFilters] = useState(true);
  const [overwrite, setOverwrite] = useState(true); // importing a resume replaces the profile; untick to keep what is filled
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const toast = useToast();
  const { session } = useAuth();
  const signedIn = Boolean(session);
  // An API with /v1/resumes keeps the PDF too (on apply); without it the file itself is never uploaded.
  const resumes = useResumes();
  const storesPdf = Boolean(resumes.data);
  const [tooLargeToKeep, setTooLargeToKeep] = useState(false);
  const read = useRef<{ file: File; text: string } | null>(null);

  useEffect(() => {
    const onOpen = () => {
      if (!signedIn) return;
      setResult(null);
      setError(null);
      setFileName(null);
      setTooLargeToKeep(false);
      setOverwrite(true);
      setOpen(true);
    };
    window.addEventListener('open_onboarding_modal', onOpen);
    if (startOpen) onOpen();
    return () => window.removeEventListener('open_onboarding_modal', onOpen);
  }, [signedIn]);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setError(null);
    setTooLargeToKeep(false);
    read.current = null;
    if (file.size > 5 * 1024 * 1024) {
      setError('Keep the file under 5 MB.');
      e.target.value = '';
      return;
    }
    setStage('reading');
    setBusy(true);
    try {
      const text = await readResumeText(file);
      if (text.length < 50) throw new Error('No text could be read from that file. If it is a scan or an image, export a text-based PDF and try again.');
      setStage('ai');
      const res = await importResumeText(text.slice(0, 50_000));
      read.current = { file, text };
      setTooLargeToKeep(/\.(pdf|docx|txt|md)$/i.test(file.name) && file.size > 2 * 1024 * 1024);
      setResult({ profile: { ...res.profile, resumeFileName: file.name, resumeText: text }, filters: filtersFrom(res.profile) });
      addLog({
        endpoint: 'POST /v1/ai/resume-import',
        action: 'Resume import',
        timestamp: new Date().toISOString(),
        status: 200,
        requestBody: { fileName: file.name, fileSizeKb: Math.round(file.size / 1024), chars: text.length, operation: 'Extract profile fields from the resume text read in this browser' },
        responseBody: { profile: res.profile, creditsLeft: res.creditsLeft },
      });
    } catch (err: unknown) {
      const { message, upgrade } = aiError(err);
      if (upgrade) setUpgradeOpen(true);
      setError(upgrade ? null : message);
      addLog({ endpoint: 'POST /v1/ai/resume-import', action: 'Resume import', timestamp: new Date().toISOString(), status: 500, requestBody: { fileName: file.name }, responseBody: { error: message } });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const apply = () => {
    if (!result) return;
    if (applyProfile) saveStoredProfile(mergeProfile(getStoredProfile(), result.profile, overwrite));
    if (applyFilters) setSearchDefaults(result.filters);
    const uid = session?.user.id;
    try {
      localStorage.setItem(uid ? `careeragent_onboarded:${uid}` : 'careeragent_onboarded', 'true');
    } catch { /* private mode */ }
    const pdf = read.current;
    const canStoreKind = Boolean(pdf && /\.(pdf|docx|txt|md)$/i.test(pdf.file.name));
    const tooLargeToStore = Boolean(storesPdf && canStoreKind && pdf && pdf.file.size > 2 * 1024 * 1024);
    toast(
      tooLargeToStore
        ? 'Profile updated; the file was read, but is too large to keep in My documents (limit 2 MB).'
        : 'Profile updated from your resume',
      'success'
    );
    setOpen(false);
    // The matching profile drives server matching and match alerts.
    if (signedIn) pushServerProfile().catch((e) => toast(`Profile saved, but matching did not update: ${e instanceof Error ? e.message : String(e)}`, 'error'));
    if (storesPdf && canStoreKind && pdf && pdf.file.size <= 2 * 1024 * 1024) {
      storeBase(pdf.file, getStoredProfile())
        .then(() => resumes.mutate())
        .catch((e) => {
          const limit = e instanceof ApiError ? limitInfo(e.status, e.body, BETA_FREE ? 'beta' : session?.subscription.plan) : null;
          toast(limit ? `Profile updated; the resume was not kept. ${limit.message}` : `Profile updated; the resume could not be kept in ${SELFHOST ? 'this install' : 'your account'}.`, 'error');
        });
    }
  };

  const p = result?.profile;
  const current = getStoredProfile();
  const hasExisting = Boolean(current.firstName || current.email || current.experiences.length);
  const found: Array<[string, string]> = p
    ? [
        ['Name', [p.firstName, p.lastName].filter(Boolean).join(' ')],
        ['Email', p.email || ''],
        ['Phone', p.phone || ''],
        ['Location', p.location || ''],
        ['Headline', p.headline || ''],
        ['Roles', p.experiences?.length ? `${p.experiences.length} (${p.experiences.slice(0, 2).map((e) => e.company).filter(Boolean).join(', ')}${p.experiences.length > 2 ? ', …' : ''})` : ''],
        ['Education', p.education?.length ? `${p.education.length}` : ''],
        ['Skills', p.skills?.length ? `${p.skills.length} (${p.skills.slice(0, 5).join(', ')}${p.skills.length > 5 ? ', …' : ''})` : ''],
        ['Search defaults', result?.filters.roles || result?.filters.keywords || ''],
      ].filter(([, v]) => v) as Array<[string, string]>
    : [];

  return (
    <>
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={result ? 'Review what was found' : 'Import your resume'}
      description={
        result
          ? 'Nothing is saved until you apply. Fields you already filled are kept unless you choose to replace them.'
          : storesPdf
          ? `The text is read from your resume in this browser and sent to ${SELFHOST ? 'the AI provider you configured in Settings' : 'CareerAgent\u2019s AI'}, which returns your profile fields. When you apply, the file (up to 2 MB) is ${SELFHOST ? 'stored in this install' : 'also kept in your account'}, under My documents, and Drafts can tailor from it.`
          : `The text is read from your resume in this browser and sent to ${SELFHOST ? 'the AI provider you configured in Settings' : 'CareerAgent\u2019s AI'}, which returns your profile fields. The file itself is never uploaded.`
      }
      size="lg"
      footer={
        result ? (
          <>
            <Button onClick={() => setResult(null)}>Choose another file</Button>
            <Button variant="primary" onClick={apply} disabled={!applyProfile && !applyFilters}>
              Apply to profile
            </Button>
          </>
        ) : (
          <Button onClick={() => setOpen(false)}>Cancel</Button>
        )
      }
    >
      {!result ? (
        <>
          <label
            className={cn(
              'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-8 text-center transition-colors',
              busy ? 'border-primary/50 bg-primary-soft/60' : 'border-border-strong bg-card hover:bg-muted'
            )}
          >
            {fileName && !error ? <FileText className="size-7 text-muted-foreground" /> : <Upload className="size-7 text-muted-foreground" />}
            <span className="text-base font-medium text-foreground">{busy ? 'Reading your resume' : fileName && !error ? fileName : 'Choose your resume'}</span>
            {busy ? (
              <AiWorking className="mt-1 w-full max-w-sm text-left" steps={['Reading the file', 'Finding your details with AI']} current={stage === 'ai' ? 1 : 0} hint="usually 15-45 s" />
            ) : (
              <span className="text-sm text-muted-foreground">PDF, Word (.docx), .txt or .md, up to 5 MB.</span>
            )}
            <input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={handleFile} disabled={busy} className="sr-only" />
          </label>
          {!busy && (
            <div className="mt-4 border-t border-border pt-4 text-sm">
              <p className="text-foreground">No resume yet? Your LinkedIn profile works as one.</p>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-muted-foreground">
                <li>
                  Open{' '}
                  <a href="https://www.linkedin.com/in/me/" target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">your LinkedIn profile</a>
                  {' '}on a computer.
                </li>
                <li>Choose Resources (or More), then Save to PDF.</li>
                <li>Choose that PDF here. You can edit anything it gets wrong before you apply.</li>
              </ol>
            </div>
          )}
          {error && (
            <p role="alert" className="mt-3 rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {error}{' '}
              <Link to="/profile" className="underline underline-offset-2" onClick={() => setOpen(false)}>
                Fill your profile by hand
              </Link>
            </p>
          )}
        </>
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-md border border-border bg-muted/40 p-4 text-sm sm:grid-cols-2">
            {found.map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="truncate font-medium text-foreground" title={v}>
                  {v}
                </dd>
              </div>
            ))}
            {found.length === 0 && <p className="text-muted-foreground sm:col-span-2">The AI returned no usable fields. Try a text-based PDF rather than a scan.</p>}
          </dl>
          <fieldset className="space-y-2.5">
            <legend className="mb-1 text-sm font-medium text-foreground">Apply to</legend>
            <label className="flex items-start gap-3 cursor-pointer">
              <input type="checkbox" checked={applyProfile} onChange={(e) => setApplyProfile(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
              <span className="text-base text-foreground">
                Profile
                <span className="block text-sm text-muted-foreground">Contact, links, experience, education, skills and summary.</span>
              </span>
            </label>
            <label className="flex items-start gap-3 cursor-pointer">
              <input type="checkbox" checked={applyFilters} onChange={(e) => setApplyFilters(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
              <span className="text-base text-foreground">
                Search defaults
                <span className="block text-sm text-muted-foreground">Target roles, keywords and exclusions for the Jobs feed.</span>
              </span>
            </label>
            {hasExisting && (
              <label className="flex items-start gap-3 cursor-pointer border-t border-border pt-3">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
                <span className="text-base text-foreground">
                  Replace fields I already filled
                  <span className="block text-sm text-muted-foreground">Off: only empty fields are filled and lists are merged.</span>
                </span>
              </label>
            )}
          </fieldset>
          {storesPdf && tooLargeToKeep && (
            <p role="status" className="text-sm text-muted-foreground">
              The file was read, but it is over 2 MB so it is too large to keep in My documents.
            </p>
          )}
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <CheckCircle2 className="size-4 text-success" />
            Work authorization and sponsorship are never inferred. Set them yourself.
          </p>
        </div>
      )}
    </Dialog>
    </>
  );
}
