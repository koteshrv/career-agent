import { BETA_FREE } from '../../lib/beta';
import { useState } from 'react';
import { Download, Star, Trash2, Upload } from 'lucide-react';
import { ApiError, saas } from '../../lib/saas/client';
import { useDocuments, useResumes } from '../../lib/saas/hooks';
import { DOCUMENT_DAYS, DOCUMENT_LIMITS, limitInfo, RESUME_LIMITS } from '../../lib/saas/limits';
import { readResumeText } from '../../lib/resumeText';
import { useAuth } from '../../context/AuthContext';
import { Section } from '../ui/page';
import { Button } from '../ui/button';
import { IconButton } from '../ui/icon-button';
import { Chip } from '../ui/chip';
import { useToast } from '../ui/toast';
import { UpgradeDialog } from '../billing/UpgradeDialog';
import { formatDate } from './format';

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const MAX_BYTES = 2 * 1024 * 1024;

function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** PDFs kept in the account (1 free, 4 Pro). Hidden on an API without /v1/resumes. */
export function AccountResumes() {
  const { session } = useAuth();
  const plan = session?.subscription.plan === 'pro' ? 'pro' : 'free';
  const { data, mutate } = useResumes();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState<{ message: string; upgrade: boolean } | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  if (!data) return null;
  const resumes = data.resumes ?? [];
  const cap = RESUME_LIMITS[plan];

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLimit(null);
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return toast('Choose a PDF.', 'error');
    if (file.size > MAX_BYTES) return toast('Keep the PDF under 2 MB.', 'error');
    setBusy(true);
    try {
      const text = await readResumeText(file);
      if (text.length < 50) throw new Error('No text could be read from that PDF. Export a text-based PDF rather than a scan.');
      await saas().uploadResume({ file, text: text.slice(0, 50_000) });
      await mutate();
      toast(`Kept ${file.name} in your account`, 'success');
    } catch (err) {
      const info = err instanceof ApiError ? limitInfo(err.status, err.body, BETA_FREE ? 'beta' : plan) : null;
      if (info) setLimit(info);
      else toast(say(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await mutate();
      if (done) toast(done, 'success');
    } catch (err) {
      toast(say(err), 'error');
    }
  };

  return (
    <Section
      id="resumes"
      title="Resumes"
      description={`PDFs kept in your account, so they follow you to any browser. Mark the one to use by default as primary.${BETA_FREE ? "" : " "}${BETA_FREE ? "" : plan === 'pro' ? `Pro keeps ${cap}.` : `Free keeps ${cap}; Pro keeps ${RESUME_LIMITS.pro}.`}`}
      panel
      actions={BETA_FREE ? undefined : <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{resumes.length} of {cap}</span>}
    >
      {resumes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No resumes yet. Add a PDF up to 2 MB.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {resumes.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium text-foreground" title={r.filename}>{r.filename}</p>
                <p className="text-xs text-muted-foreground">{kb(r.size)} · added {formatDate(r.created_at)}</p>
              </div>
              {r.is_primary ? (
                <Chip size="sm" tone="good">Primary</Chip>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => act(() => saas().setPrimaryResume(r.id), `${r.filename} is now primary`)}>
                  <Star />
                  Make primary
                </Button>
              )}
              <IconButton label={`Download ${r.filename}`} size="sm" onClick={() => saas().resumeFile(r.id).then((b) => saveBlob(b, r.filename), (err) => toast(say(err), 'error'))}>
                <Download />
              </IconButton>
              <IconButton label={`Delete ${r.filename}`} size="sm" tone="danger" onClick={() => act(() => saas().deleteResume(r.id), `Deleted ${r.filename}`)}>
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

      <div className="mt-4">
        <Button asChild disabled={busy}>
          <label className="cursor-pointer">
            <Upload />
            {busy ? 'Uploading' : 'Add a PDF'}
            <input type="file" accept="application/pdf,.pdf" onChange={upload} disabled={busy} className="sr-only" />
          </label>
        </Button>
      </div>
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
    </Section>
  );
}

const KIND_LABEL: Record<string, string> = { tailored_resume: 'Tailored resume', resume: 'Tailored resume', cover_letter: 'Cover letter', cold_email: 'Cold email' };

/** Generated PDFs the account keeps for a while. Hidden on an API without /v1/documents. */
export function AccountDocuments() {
  const { session } = useAuth();
  const plan = session?.subscription.plan === 'pro' ? 'pro' : 'free';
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
      description={BETA_FREE ? 'Tailored resumes and cover letters you saved from Drafts.' : `Tailored resumes and cover letters you saved from Drafts. We keep your latest ${DOCUMENT_LIMITS[plan]}${plan === 'free' && !BETA_FREE ? ` (${DOCUMENT_LIMITS.pro} on Pro)` : ''}, each for ${DOCUMENT_DAYS} days; download anything you want to keep longer.`}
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
