import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { WorkingMark } from './AiWorking';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Field, Input } from './ui/field';
import { useToast } from './ui/toast';
import { useAuth } from '../context/AuthContext';
import { getStoredProfile, saveStoredProfile, setSearchDefaults, useAccountStatus, useProfileReadyForAi } from '../lib/profileStorage';
import { aiError, importResumeText } from '../lib/saas/ai';
import { readResumeText } from '../lib/resumeText';
import { pushServerProfile } from '../lib/serverProfile';
import { applyDraft, draftFrom, type OnboardingDraft } from '../lib/onboarding';
import { mergeProfile } from './ResumeImportDialog';
import { storeBase } from '../lib/resumeBases';
import { useResumes } from '../lib/saas/hooks';

// Per account: a flag shared by the whole browser hid the flow from every later signup on it (and from a re-created account).
const flag = (id?: string) => `careeragent_onboarded:${id ?? ''}`;
const seen = (id?: string) => {
  try { return localStorage.getItem(flag(id)) === 'true'; } catch { return false; }
};
const markSeen = (id?: string) => {
  if (!id) return;
  try { localStorage.setItem(flag(id), 'true'); } catch { /* private window: it may show again next visit */ }
};

/**
 * First sign-in with no profile: 1 upload the resume, 2 confirm six fields, 3 land on For you. Skippable at any step.
 * Reuses the resume-import AI call and the profile and search-default stores; nothing here has its own API.
 */
export function Onboarding() {
  const { session } = useAuth();
  const status = useAccountStatus();
  const profileReady = useProfileReadyForAi();
  const [dismissed, setDismissed] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [tooLargeToKeep, setTooLargeToKeep] = useState(false);
  const imported = useRef<ReturnType<typeof getStoredProfile> | null>(null);
  const file = useRef<File | null>(null);
  const resumes = useResumes();
  const navigate = useNavigate();
  const toast = useToast();
  const uid = session?.user.id;
  const wasSeen = seen(uid);

  useEffect(() => {
    if (profileReady) markSeen(uid);
  }, [profileReady, uid]);

  const open = Boolean(session) && status === 'ready' && !profileReady && !wasSeen && !dismissed;
  if (!open) return null;

  const skip = () => {
    markSeen(uid);
    setDismissed(true);
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError(null);
    setTooLargeToKeep(false);
    if (f.size > 5 * 1024 * 1024) return setError('Keep the file under 5 MB.');
    setBusy(true);
    try {
      const text = await readResumeText(f);
      if (text.length < 50) throw new Error('No text could be read from that file. If it is a scan, export a text-based PDF and try again.');
      const res = await importResumeText(text.slice(0, 50_000));
      const merged = mergeProfile(getStoredProfile(), { ...res.profile, resumeFileName: f.name, resumeText: text }, false);
      file.current = f;
      setTooLargeToKeep(f.size > 2 * 1024 * 1024);
      imported.current = merged;
      setDraft(draftFrom(merged));
      setStep(2);
    } catch (err) {
      setError(aiError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!draft) return;
    const { profile, defaults } = applyDraft(imported.current ?? getStoredProfile(), draft);
    saveStoredProfile(profile);
    setSearchDefaults(defaults);
    // Keep the file as the default base resume (with its content filled from this profile) so Drafts works at once.
    const kept = file.current;
    if (kept && resumes.data) {
      if (kept.size <= 2 * 1024 * 1024) {
        storeBase(kept, profile).then(() => resumes.mutate()).catch(() => toast('Profile saved; the resume file could not be kept in your account. Add it under My documents.', 'error'));
      } else {
        toast('Profile saved; the file was read, but is too large to keep in My documents (limit 2 MB).');
      }
    }
    markSeen(uid);
    setDismissed(true);
    pushServerProfile().catch(() => toast('Profile saved, but matching did not update. Try again from your profile.', 'error'));
    navigate('/matches');
  };

  const set = (k: keyof OnboardingDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => (d ? { ...d, [k]: e.target.value } : d));

  return (
    <Dialog
      open
      onClose={skip}
      size="md"
      title={step === 1 ? 'Start with your resume' : 'Check what we found'}
      description={`Step ${step} of 3 · ${step === 1 ? 'Upload your resume' : 'Review your profile'} · then your matches`}
      footer={
        <>
          <Button variant="ghost" onClick={skip}>Skip for now</Button>
          {step === 2 && <Button variant="primary" onClick={save}>Save and see my jobs</Button>}
        </>
      }
    >
      {step === 1 || !draft ? (
        <>
          <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-strong bg-card p-8 text-center hover:bg-muted">
            {busy ? <WorkingMark className="size-7" /> : <Upload className="size-7 text-muted-foreground" aria-hidden="true" />}
            <span className="text-base font-medium text-foreground">{busy ? 'Reading your resume' : 'Choose your resume'}</span>
            <span className="text-sm text-muted-foreground">{busy ? 'This usually takes 15 to 45 seconds. Keep this window open.' : 'PDF, Word (.docx), .txt or .md, up to 5 MB (up to 2 MB to keep the file in My documents). We read it in your browser and send the text to the AI.'}</span>
            <input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={onFile} disabled={busy} className="sr-only" />
          </label>
          {error && <p role="alert" className="mt-3 rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error} Choose the file again to retry, or skip and fill your profile by hand.</p>}
        </>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Current or target role" className="sm:col-span-2"><Input value={draft.role} onChange={set('role')} placeholder="Backend Engineer" /></Field>
          <Field label="Total experience (years)"><Input inputMode="decimal" value={draft.years} onChange={set('years')} placeholder="4" /></Field>
          <Field label="Preferred cities" hint="Comma separated"><Input value={draft.cities} onChange={set('cities')} placeholder="Bengaluru, Pune" /></Field>
          <Field label="Skills" hint="Comma separated" className="sm:col-span-2"><Input value={draft.skills} onChange={set('skills')} placeholder="Java, Spring Boot, AWS" /></Field>
          <Field label="Notice period (days)"><Input inputMode="numeric" value={draft.notice} onChange={set('notice')} placeholder="30" /></Field>
          <Field label="Expected CTC (LPA)"><Input inputMode="decimal" value={draft.ctc} onChange={set('ctc')} placeholder="25" /></Field>
          {tooLargeToKeep && resumes.data && (
            <p role="status" className="text-sm text-muted-foreground sm:col-span-2">
              The file was read, but it is over 2 MB so it is too large to keep in My documents.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
