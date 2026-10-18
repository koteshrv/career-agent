import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Copy, Check, Sparkles, FileText, Mail, Download, Upload, CloudUpload, UserRound } from 'lucide-react';
import { diffResumes } from '../lib/resumeDiff';
import { draftKey, getDraft, saveDraft } from '../lib/drafts';
import { Button } from '../components/ui/button';
import { Field, Input, Textarea } from '../components/ui/field';
import { SegmentedControl } from '../components/ui/segmented';
import { Page, PageHeader } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { getStoredProfile } from '../lib/profileStorage';
import { sendExtensionMessage, type MaterialKind } from '../lib/extensionBridge';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { addLog } from '../lib/logger';
import { cn } from '../lib/utils';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { useAiGate } from '../lib/saas/flags';
import { aiError, draftWithAi, tailorResume } from '../lib/saas/ai';
import { ApiError, saas } from '../lib/saas/client';
import { parseResumeDraft, profileResume, resumeText, type TailoredResume } from '../lib/tailoredResume';
import { ResumeEditor, ResumePreview } from '../components/ResumeEditor';
import { useDocuments } from '../lib/saas/hooks';

const KINDS: Array<{ value: MaterialKind; label: string; title: string }> = [
  { value: 'resume', label: 'Tailored resume', title: 'Resume for this job' },
  { value: 'cover_letter', label: 'Cover letter', title: 'Cover letter' },
  { value: 'cold_email', label: 'Cold email', title: 'Cold email' },
];

function readContext(): { jobId?: string; company: string; title: string; description: string } | null {
  try {
    const raw = sessionStorage.getItem('careeragent_draft_context');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** An API that predates a route answers 404 with no `code` (a missing job is 404 not_found). */
const notOnServer = (e: unknown) => e instanceof ApiError && e.status === 404 && !e.code;

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
const fromBase64 = (b64: string) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'application/pdf' });


export function Drafts() {
  const [params] = useSearchParams();
  const ctx = readContext();
  const extension = useExtensionStatus();
  const toast = useToast();
  const [kind, setKind] = useState<MaterialKind>((params.get('kind') as MaterialKind) || 'resume');
  const [company, setCompany] = useState(params.get('company') || ctx?.company || '');
  const [jobTitle, setJobTitle] = useState(params.get('title') || ctx?.title || '');
  const [description, setDescription] = useState(ctx?.description || '');
  // Letters and emails are text; a resume is the structured JSON from POST /v1/ai/tailor.
  const [output, setOutput] = useState('');
  const [resume, setResume] = useState<TailoredResume | null>(null);
  // Bumped when a different resume loads, so the editor drops its local text.
  const [resumeVersion, setResumeVersion] = useState(0);
  const [dropped, setDropped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aiGate = useAiGate('ai_drafts');
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  // Which of the new routes this API does not have yet (web can deploy before the API).
  const [missing, setMissing] = useState<{ tailor?: boolean; render?: boolean }>({});
  const [view, setView] = useState<'edit' | 'preview' | 'compare'>('edit');
  const [changes, setChanges] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const key = draftKey(kind, ctx?.jobId, company, jobTitle);
  const isResume = kind === 'resume';
  useEffect(() => {
    const d = getDraft(key);
    const r = isResume && d ? parseResumeDraft(d.text) : null;
    setOutput(isResume ? '' : d?.text ?? '');
    setResume(r);
    setResumeVersion((v) => v + 1);
    setDropped([]);
    // An older draft's PDF was typeset from LaTeX; it still downloads, but there is nothing to edit.
    setPdf(d?.pdf ?? null);
    setChanges(d?.changes ?? []);
    setSavedAt(d?.savedAt ?? null);
    setView('edit');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const persist = (text: string, pdfData: string | null, changeList: string[]) => {
    const now = new Date().toISOString();
    saveDraft({ key, jobId: ctx?.jobId, company, title: jobTitle, kind, text, pdf: pdfData, changes: changeList, savedAt: now });
    setSavedAt(now);
  };
  const profile = getStoredProfile();
  const current = KINDS.find((k) => k.value === kind)!;
  const profileThin = !profile.firstName && profile.experiences.length === 0 && profile.skills.length === 0;

  useEffect(() => {
    const k = params.get('kind') as MaterialKind | null;
    if (k && KINDS.some((x) => x.value === k)) setKind(k);
  }, [params]);

  const loadResume = (r: TailoredResume, changeList: string[]) => {
    setResume(r);
    setResumeVersion((v) => v + 1);
    setPdf(null);
    setChanges(changeList);
    setView('edit');
    persist(JSON.stringify(r), null, changeList);
  };
  // An edit makes the PDF stale; the next download renders again.
  const editResume = (r: TailoredResume) => {
    setResume(r);
    setPdf(null);
    persist(JSON.stringify(r), null, changes);
  };
  const fromProfile = () => {
    setError(null);
    setDropped([]);
    loadResume(profileResume(profile), []);
  };

  const generate = async () => {
    if (aiGate !== 'ok') return; // Enter in a field submits even when the button is gated.
    setError(null);
    setCopied(false);
    setBusy(true);
    const job = { title: jobTitle, company, description: description.slice(0, 8000) };
    const endpoint = isResume ? 'POST /v1/ai/tailor' : 'POST /v1/ai/draft';
    try {
      if (isResume) {
        const res = await tailorResume({ job, profile });
        loadResume(res.resume, res.changes ?? []);
        setDropped(res.dropped ?? []);
        addLog({ endpoint, action: 'Draft: Tailored resume', timestamp: new Date().toISOString(), status: 200, requestBody: { company, title: jobTitle }, responseBody: { experience: res.resume.experience.length, dropped: res.dropped?.length ?? 0, creditsLeft: res.creditsLeft } });
      } else {
        const res = await draftWithAi({ kind, job, profile });
        setOutput(res.text);
        setChanges([]);
        persist(res.text, null, []);
        addLog({
          endpoint,
          action: `Draft: ${current.label}`,
          timestamp: new Date().toISOString(),
          status: 200,
          requestBody: { kind, company, title: jobTitle, description, profile: { name: `${profile.firstName} ${profile.lastName}`.trim(), skills: profile.skills.length, experiences: profile.experiences.length } },
          responseBody: { chars: res.text.length, creditsLeft: res.creditsLeft, text: res.text },
        });
      }
    } catch (e: unknown) {
      if (isResume && notOnServer(e)) {
        setMissing((m) => ({ ...m, tailor: true }));
        return;
      }
      const { message, upgrade } = aiError(e);
      if (upgrade) setUpgradeOpen(true);
      else setError(message);
      addLog({ endpoint, action: `Draft: ${current.label}`, timestamp: new Date().toISOString(), status: e instanceof ApiError ? e.status : 500, requestBody: { kind, company, title: jobTitle }, responseBody: { error: message } });
    } finally {
      setBusy(false);
    }
  };

  const plainText = isResume ? (resume ? resumeText(resume) : '') : output;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainText);
      setCopied(true);
      toast('Copied', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy', 'error');
    }
  };

  const saveFile = (data: Blob, name: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(data);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const fileStem = `${(company || 'draft').replace(/[^\w-]+/g, '-')}-${kind.replace('_', '-')}`;
  const downloadText = () => saveFile(new Blob([output], { type: 'text/markdown' }), `${fileStem}.md`);

  /** The current resume's PDF: the cached one, or a fresh render on the server. Null after telling the user why not. */
  const ensurePdf = async (): Promise<Blob | null> => {
    if (pdf) return fromBase64(pdf);
    if (!resume) return null;
    setRendering(true);
    try {
      const blob = await saas().renderResume(resume);
      const b64 = await toBase64(blob);
      setPdf(b64);
      persist(JSON.stringify(resume), b64, changes);
      return blob;
    } catch (e) {
      if (notOnServer(e)) setMissing((m) => ({ ...m, render: true }));
      else toast(e instanceof Error ? e.message : String(e), 'error');
      return null;
    } finally {
      setRendering(false);
    }
  };
  const downloadPdf = async () => {
    const blob = await ensurePdf();
    if (blob) saveFile(blob, `${fileStem}.pdf`);
  };

  // Signed in on an API with /v1/documents, the PDF can be kept in the account (Account, Documents).
  const documents = useDocuments();
  const [keeping, setKeeping] = useState(false);
  const keepInAccount = async () => {
    setKeeping(true);
    try {
      const file = await ensurePdf();
      if (!file) return;
      await saas().uploadDocument({ file, filename: `${fileStem}.pdf`, kind: 'tailored_resume', company: company || undefined, title: jobTitle || undefined });
      await documents.mutate();
      toast('Saved to your account, under Account, Documents', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setKeeping(false);
    }
  };

  const useForUploads = async () => {
    const file = await ensurePdf();
    if (!file) return;
    try {
      await sendExtensionMessage({ action: 'save_resume', payload: { name: `${fileStem}.pdf`, type: 'application/pdf', data: await toBase64(file) } });
      toast('The extension will upload this resume when a form asks for one', 'success');
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const diff = useMemo(
    () => (isResume && resume ? diffResumes(resumeText(profileResume(profile)), resumeText(resume)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isResume, resume]
  );

  const submit = (
    <Button type="submit" variant="primary" disabled={busy || !description.trim()}>
      <Sparkles className={busy ? 'animate-pulse' : ''} />
      {busy ? 'Writing' : isResume ? 'Tailor resume with AI' : `Write ${current.label.toLowerCase()} with AI`}
    </Button>
  );
  const hasOutput = isResume ? !!resume || !!pdf : !!output;

  return (
    <Page width="wide">
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <PageHeader
        title="Drafts"
        description={
          isResume
            ? 'AI reorders and rewords your profile for the posting. It never adds employers, dates, degrees or numbers you did not list. Edit the wording, then download the PDF. Tailoring uses one AI credit; the PDF is free.'
            : 'Written by AI from your profile and the posting. Each draft uses one AI credit. Edit before you send.'
        }
      />
      {profileThin && (
        <p className="mb-5 rounded-md border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-foreground">
          Your profile is empty, so drafts will be generic.{' '}
          <Link to="/profile" className="font-medium text-primary-text underline-offset-2 hover:underline">
            Fill it in first.
          </Link>
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[5fr_6fr]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            generate();
          }}
          className="min-w-0 space-y-4"
        >
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">What to draft</p>
            <SegmentedControl ariaLabel="Material" value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Company">
              <Input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Stripe" />
            </Field>
            <Field label="Job title">
              <Input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="Senior Software Engineer" />
            </Field>
          </div>
          <Field label="Job description" hint={ctx?.description ? 'Filled from the posting you opened. Edit freely.' : 'Paste the posting. The more of it, the better the draft.'}>
            <Textarea rows={12} required value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {error && (
            <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!(isResume && missing.tailor) && <UpgradeGate feature="ai_drafts">{submit}</UpgradeGate>}
            {isResume && (
              <Button type="button" onClick={fromProfile} disabled={busy} title="Your profile as a resume, without AI">
                <UserRound />
                From my profile
              </Button>
            )}
          </div>
        </form>

        <div className="flex min-h-[420px] min-w-0 flex-col rounded-md border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
            <h2 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-base font-semibold text-foreground">
              {kind === 'cold_email' ? <Mail className="size-4 text-muted-foreground" /> : <FileText className="size-4 text-muted-foreground" />}
              {current.title}
              {savedAt && <span className="whitespace-nowrap text-xs font-normal text-muted-foreground">saved {new Date(savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
            </h2>
            {hasOutput && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {isResume ? (
                  <>
                    {!missing.render && (
                      <Button size="sm" variant="primary" onClick={downloadPdf} disabled={rendering}>
                        <Download />
                        {rendering ? 'Making PDF' : 'Download PDF'}
                      </Button>
                    )}
                    {documents.data && !missing.render && (
                      <Button size="sm" onClick={keepInAccount} disabled={keeping || rendering} title="Keep this PDF in your account">
                        <CloudUpload />
                        {keeping ? 'Saving' : 'Save to account'}
                      </Button>
                    )}
                    {extension && !missing.render && (
                      <Button size="sm" onClick={useForUploads} disabled={rendering} title="Attach this PDF when the extension autofills an application">
                        <Upload />
                        Use for uploads
                      </Button>
                    )}
                  </>
                ) : (
                  <Button size="sm" onClick={downloadText} title="Markdown source">
                    <Download />
                    .md
                  </Button>
                )}
                {plainText && (
                  <Button size="sm" onClick={copy}>
                    {copied ? <Check className="text-success" /> : <Copy />}
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                )}
              </div>
            )}
          </div>
          {isResume && (missing.tailor || missing.render) && (
            <p className="border-b border-border bg-muted px-4 py-2.5 text-sm text-muted-foreground">
              {missing.tailor && missing.render
                ? 'AI tailoring and PDF download are coming soon. Until then, start from your profile, edit the wording here and copy the text.'
                : missing.tailor
                  ? 'AI tailoring is coming soon. Until then, start from your profile and edit the wording here.'
                  : 'PDF download is coming soon. Copy the text for now.'}
            </p>
          )}
          {isResume && resume && !busy && (
            <div className="border-b border-border px-4 py-2">
              <SegmentedControl
                size="sm"
                ariaLabel="Resume view"
                value={view}
                onChange={setView}
                options={[
                  { value: 'edit', label: 'Edit' },
                  { value: 'preview', label: 'Preview' },
                  { value: 'compare', label: 'Compare' },
                ]}
              />
            </div>
          )}
          {busy ? (
            <div className="space-y-3 p-5" aria-busy="true">
              <div className="h-4 w-1/2 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-full animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-11/12 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-3/4 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-5/6 animate-pulse rounded-sm bg-muted" />
            </div>
          ) : isResume && resume ? (
            <div className="flex-1 overflow-auto">
              {(changes.length > 0 || dropped.length > 0) && view !== 'preview' && (
                <div className="space-y-2 border-b border-border px-4 py-3 text-sm">
                  {changes.length > 0 && (
                    <div>
                      <p className="text-xs text-muted-foreground">What the AI says it changed</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-foreground">
                        {changes.map((c, i) => <li key={i}>{c}</li>)}
                      </ul>
                    </div>
                  )}
                  {dropped.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">Removed because your profile does not say it ({dropped.length})</summary>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words text-muted-foreground">
                        {dropped.map((d, i) => <li key={i}>{d}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              )}
              {view === 'edit' ? (
                <ResumeEditor key={resumeVersion} resume={resume} onChange={editResume} />
              ) : view === 'preview' ? (
                <ResumePreview resume={resume} />
              ) : (
                <>
                  <p className="sticky top-0 border-b border-border bg-card px-4 py-2 text-xs text-muted-foreground">
                    Against the facts in your profile ·{' '}
                    <span className="text-success">{diff.filter((d) => d.kind === 'added').length} added</span> ·{' '}
                    <span className="text-destructive">{diff.filter((d) => d.kind === 'removed').length} removed</span> · {diff.filter((d) => d.kind === 'same').length} kept
                  </p>
                  <ol className="p-2 font-sans text-sm leading-relaxed">
                    {diff.map((d, i) => (
                      <li
                        key={i}
                        className={cn(
                          'flex gap-2 rounded-xs px-2 py-0.5',
                          d.kind === 'added' && 'bg-tint-green text-foreground',
                          d.kind === 'removed' && 'bg-tint-pink text-muted-foreground line-through decoration-destructive/60',
                          d.kind === 'same' && 'text-muted-foreground'
                        )}
                      >
                        <span aria-hidden="true" className="w-3 shrink-0 select-none text-center">{d.kind === 'added' ? '+' : d.kind === 'removed' ? '−' : ''}</span>
                        <span className="sr-only">{d.kind === 'added' ? 'Added: ' : d.kind === 'removed' ? 'Removed: ' : ''}</span>
                        <span className="min-w-0 break-words">{d.text}</span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </div>
          ) : isResume && pdf ? (
            <p className="m-auto max-w-xs p-6 text-center text-sm text-muted-foreground">
              This is an older resume draft. Its PDF still downloads; tailor again to edit it here.
            </p>
          ) : output ? (
            <Textarea aria-label="Draft text" value={output} onChange={(e) => setOutput(e.target.value)} className="min-h-[380px] flex-1 rounded-none border-0 font-sans text-[15px] leading-relaxed focus:ring-0" />
          ) : (
            <p className="m-auto max-w-xs p-6 text-center text-sm text-muted-foreground">
              {isResume ? 'A one-page resume from the facts in your profile, reordered and reworded for this posting.' : kind === 'cover_letter' ? 'A short, specific letter that names what in the posting matches your experience.' : 'A four-line note to a recruiter or hiring manager.'}
            </p>
          )}
        </div>
      </div>
    </Page>
  );
}
