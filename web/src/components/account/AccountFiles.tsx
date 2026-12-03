import { BETA_FREE } from '../../lib/beta';
import { useState } from 'react';
import { Download, FileText, Pencil, Star, Trash2, Upload } from 'lucide-react';
import { ApiError, saas } from '../../lib/saas/client';
import { useDocuments, useResumes } from '../../lib/saas/hooks';
import { DOCUMENT_DAYS, DOCUMENT_LIMITS, limitInfo, RESUME_LIMITS } from '../../lib/saas/limits';
import { BASE_ACCEPT, baseName, baseReady, structureBase, supportsBases, typeLabel, uploadBase } from '../../lib/resumeBases';
import { getStoredProfile } from '../../lib/profileStorage';
import { RESUME_TEMPLATES } from '../../lib/resumeTemplates';
import { Dialog } from '../ui/dialog';
import { confirmDialog } from '../ui/confirm';
import { Input } from '../ui/field';
import { useAuth } from '../../context/AuthContext';
import { Section } from '../ui/page';
import { Button } from '../ui/button';
import { IconButton } from '../ui/icon-button';
import { Chip } from '../ui/chip';
import { useToast } from '../ui/toast';
import { UpgradeDialog } from '../billing/UpgradeDialog';
import { ResumeHint } from '../ResumeHint';
import { formatDate } from './format';
import type { PlanId } from '../../lib/saas/types';
import { track } from '../../lib/track';

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Base resumes kept in the account (5 on Free, 10 on Pro): PDF, Word, text or the user's own LaTeX, each named, one
 * the default. Tailoring starts from one and never changes it. Hidden on an API without /v1/resumes.
 */
export function AccountResumes() {
  const { session } = useAuth();
  const plan: PlanId = session?.subscription.plan ?? 'free';
  const { data, mutate } = useResumes();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [limit, setLimit] = useState<{ message: string; upgrade: boolean } | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  if (!data) return null;
  const resumes = data.resumes ?? [];
  const cap = RESUME_LIMITS[plan];
  const named = resumes.some(supportsBases);

  const add = async (file: File, name?: string) => {
    setLimit(null);
    setBusy('upload');
    try {
      await uploadBase(file, name);
      await mutate();
      toast(`Kept ${name ?? file.name} in your account`, 'success');
      return true;
    } catch (err) {
      const info = err instanceof ApiError ? limitInfo(err.status, err.body, BETA_FREE ? 'beta' : plan) : null;
      if (info) setLimit(info);
      else toast(say(err), 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };
  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await add(file);
  };
  const addTemplate = async (t: (typeof RESUME_TEMPLATES)[number]) => {
    if (await add(new File([t.tex], `${t.id}-template.tex`, { type: 'application/x-tex' }), `${t.name} template`)) {
      track('resume_build', { action: 'template' });
      setTemplatesOpen(false);
    }
  };

  const act = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      await mutate();
      if (done) toast(done, 'success');
    } catch (err) {
      toast(say(err), 'error');
    } finally {
      setBusy(null);
    }
  };
  const rename = (id: string, name: string) => {
    setRenaming(null);
    if (name.trim()) void act(`rename:${id}`, () => saas().updateResume(id, { name: name.trim() }));
  };

  return (
    <Section
      id="resumes"
      title="Resumes"
      description={`Keep a resume for each kind of role (say Backend and Data engineering): a PDF, a Word file, plain text or your own LaTeX. Tailoring starts from the one you pick, the default first, and never changes it.${BETA_FREE ? '' : ` Your plan keeps up to ${cap}.`}`}
      panel
      actions={BETA_FREE ? undefined : <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{resumes.length} of {cap}</span>}
    >
      {resumes.length === 0 ? (
        <>
          <ResumeHint className="mb-3" to="/profile#resume" message="Add your resume to get tailored drafts and AI match scores." actionLabel="Add resume" onClick={() => window.dispatchEvent(new CustomEvent('open_onboarding_modal'))} />
          <p className="text-sm text-muted-foreground">No resumes yet. Add one up to 2 MB.</p>
        </>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {resumes.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                {renaming?.id === r.id ? (
                  <form onSubmit={(e) => { e.preventDefault(); rename(r.id, renaming.name); }} className="flex gap-2">
                    <Input aria-label="Resume name" autoFocus maxLength={80} value={renaming.name} onChange={(e) => setRenaming({ id: r.id, name: e.target.value })} onBlur={() => rename(r.id, renaming.name)} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
                  </form>
                ) : (
                  <p className="truncate text-sm font-medium text-foreground" title={r.filename}>{baseName(r)}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {[named && typeLabel(r), r.filename !== baseName(r) && r.filename, kb(r.size), `added ${formatDate(r.created_at)}`].filter(Boolean).join(' · ')}
                </p>
                {supportsBases(r) && !baseReady(r) && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Not ready for tailoring yet: fill its sections{' '}
                    <button type="button" className="underline hover:text-foreground" disabled={busy !== null} onClick={() => act(`data:${r.id}`, () => structureBase(r.id, 'profile', getStoredProfile()), 'Filled from your profile')}>from your profile</button>{' '}
                    or{' '}
                    <button type="button" className="underline hover:text-foreground" disabled={busy !== null} onClick={() => act(`data:${r.id}`, () => structureBase(r.id, 'ai', getStoredProfile()), 'Read with AI')}>by reading it with AI</button>
                    {BETA_FREE ? '' : ' (half a credit)'}.{busy === `data:${r.id}` && ' Working…'}
                  </p>
                )}
              </div>
              {r.is_primary ? (
                <Chip size="sm" tone="good">Default</Chip>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => act(`primary:${r.id}`, () => saas().setPrimaryResume(r.id), `${baseName(r)} is now the default`)}>
                  <Star />
                  Make default
                </Button>
              )}
              {supportsBases(r) && (
                <IconButton label={`Rename ${baseName(r)}`} size="sm" onClick={() => setRenaming({ id: r.id, name: baseName(r) })}>
                  <Pencil />
                </IconButton>
              )}
              <IconButton label={`Download ${r.filename}`} size="sm" onClick={() => saas().resumeFile(r.id).then((b) => saveBlob(b, r.filename), (err) => toast(say(err), 'error'))}>
                <Download />
              </IconButton>
              <IconButton
                label={`Delete ${baseName(r)}`}
                size="sm"
                tone="danger"
                disabled={busy !== null}
                onClick={async () => {
                  if (await confirmDialog(`This removes "${baseName(r)}" from your account. Tailoring will no longer use it.`, 'Delete', 'Delete resume?')) {
                    void act(`delete:${r.id}`, () => saas().deleteResume(r.id), `Deleted ${baseName(r)}`);
                  }
                }}
              >
                <Trash2 />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      {limit && (
        <div role="alert" className="mt-4 rounded-md border border-warning/30 bg-warning-soft p-3.5 text-sm text-foreground">
          <p>{limit.message}</p>
          {limit.upgrade && !BETA_FREE && (
            <Button size="sm" variant="primary" className="mt-3" onClick={() => setUpgradeOpen(true)}>
              Upgrade to Pro
            </Button>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button asChild disabled={busy === 'upload'}>
          <label className="cursor-pointer">
            <Upload />
            {busy === 'upload' ? 'Uploading' : 'Add a resume'}
            <input type="file" accept={named || resumes.length === 0 ? BASE_ACCEPT : 'application/pdf,.pdf'} onChange={upload} disabled={busy === 'upload'} className="sr-only" />
          </label>
        </Button>
        {(named || resumes.length === 0) && (
          <Button variant="secondary" disabled={busy === 'upload'} onClick={() => setTemplatesOpen(true)}>
            <FileText />
            Start from a template
          </Button>
        )}
      </div>
      <div>
        <p className="mt-1.5 text-xs text-muted-foreground">PDF, Word (.docx), .txt, .md or .tex, up to 2 MB. A .tex is checked: no \input, images or shell commands.</p>
      </div>
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <Dialog open={templatesOpen} onClose={() => setTemplatesOpen(false)} title="Start from a template" description="No LaTeX resume yet? Pick a layout. It is kept as a LaTeX resume with sample text: download it, put your own details in, and upload it again. Tailoring then edits it in place, like any .tex.">
        <ul className="space-y-2">
          {RESUME_TEMPLATES.map((t) => (
            <li key={t.id} className="rounded-md border border-border p-3">
              <p className="text-sm font-medium text-foreground">{t.name}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t.blurb}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="primary" disabled={busy === 'upload'} onClick={() => addTemplate(t)}>Add to my resumes</Button>
                <Button size="sm" variant="ghost" onClick={() => saveBlob(new Blob([t.tex], { type: 'application/x-tex' }), `${t.id}-template.tex`)}>
                  <Download />
                  Download .tex
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {limit && <p role="alert" className="mt-3 text-sm text-foreground">{limit.message}</p>}
      </Dialog>
    </Section>
  );
}

const KIND_LABEL: Record<string, string> = { tailored_resume: 'Tailored resume', resume: 'Tailored resume', cover_letter: 'Cover letter', cold_email: 'Cold email', referral: 'Referral' };

/** Generated PDFs the account keeps for a while. Hidden on an API without /v1/documents. */
export function AccountDocuments() {
  const { session } = useAuth();
  const plan: PlanId = session?.subscription.plan ?? 'free';
  const { data, mutate } = useDocuments();
  const toast = useToast();
  if (!data) return null;
  const docs = data.documents ?? [];

  const remove = async (id: string, name: string) => {
    try {
      await saas().deleteDocument(id);
      await mutate();
      toast(`Deleted ${name}`, 'success');
    } catch (err) {
      toast(say(err), 'error');
    }
  };

  return (
    <Section
      id="documents"
      title="Documents"
      description={BETA_FREE ? 'Tailored resumes and cover letters you saved from Drafts.' : `Tailored resumes and cover letters you saved from Drafts. We keep your latest ${DOCUMENT_LIMITS[plan]}, each for ${DOCUMENT_DAYS} days; download anything you want to keep longer.`}
      panel
    >
      {docs.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing saved yet. In Drafts, use Save to account on a PDF.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground" title={d.filename}>
                  {[d.company, d.title].filter(Boolean).join(' · ') || d.filename}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[KIND_LABEL[d.kind ?? ''] ?? 'Document', kb(d.size), `saved ${formatDate(d.created_at)}`, d.expires_at ? `kept until ${formatDate(d.expires_at)}` : ''].filter(Boolean).join(' · ')}
                </p>
              </div>
              <IconButton label={`Download ${d.filename}`} size="sm" onClick={() => saas().documentFile(d.id).then((b) => saveBlob(b, d.filename), (err) => toast(say(err), 'error'))}>
                <Download />
              </IconButton>
              <IconButton label={`Delete ${d.filename}`} size="sm" tone="danger" onClick={() => remove(d.id, d.filename)}>
                <Trash2 />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
