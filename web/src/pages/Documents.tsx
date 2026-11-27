import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, FileText, Mail, Pencil, Trash2 } from 'lucide-react';
import { Page, PageHeader, Section } from '../components/ui/page';
import { EmptyState } from '../components/ui/empty-state';
import { Button } from '../components/ui/button';
import { IconButton } from '../components/ui/icon-button';
import { useToast } from '../components/ui/toast';
import { AccountDocuments, AccountResumes } from '../components/account/AccountFiles';
import { formatDate } from '../components/account/format';
import { deleteDraft, useDrafts, type SavedDraft } from '../lib/drafts';
import { deleteNote, useNotes, type LinkedinNote } from '../lib/linkedinNotes';
import { saas } from '../lib/saas/client';
import { parseResumeDraft } from '../lib/tailoredResume';

const KIND_LABEL: Record<string, string> = { resume: 'Tailored resume', cover_letter: 'Cover letter', cold_email: 'Cold email', referral: 'Referral', linkedin_note: 'LinkedIn note' };
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isTex = (t: string) => /\\begin\s*\{document\}/.test(t);
const stem = (d: SavedDraft | LinkedinNote) => [d.kind === 'resume' ? 'resume' : d.kind, d.company, d.title].filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'draft';

function save(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Everything the account holds for the user: drafts made per job, uploaded resumes, saved PDFs. */
export function Documents() {
  const drafts = [...Object.values(useDrafts()), ...Object.values(useNotes())].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const open = (d: SavedDraft | LinkedinNote) => {
    try {
      sessionStorage.setItem('careeragent_draft_context', JSON.stringify({ jobId: d.jobId, company: d.company, title: d.title, description: '' }));
    } catch { /* the company and title in the address still find it */ }
    navigate(`/drafts?kind=${d.kind}${d.jobId ? `&job=${encodeURIComponent(d.jobId)}` : ''}&company=${encodeURIComponent(d.company)}&title=${encodeURIComponent(d.title)}`);
  };

  const download = async (d: SavedDraft | LinkedinNote) => {
    setBusy(d.key);
    try {
      if (d.kind !== 'resume') return save(new Blob([d.text], { type: 'text/markdown' }), `${stem(d)}.md`);
      const resume = parseResumeDraft(d.text);
      if (resume) return save(await saas().renderResume(resume), `${stem(d)}.pdf`);
      if (isTex(d.text)) return save(await saas().renderLatex(d.text), `${stem(d)}.pdf`);
      open(d); // an old draft with only a PDF: the Drafts page still has it
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Page width="narrow">
      <PageHeader title="My documents" description="Resumes, cover letters and cold emails you have drafted, the resumes you uploaded, and PDFs you saved." />

      <Section
        id="drafts"
        title="Drafts"
        description="Made in Drafts for a job. The newest 24 are kept."
        panel
        actions={drafts.length > 0 ? <Button asChild size="sm"><Link to="/drafts">New draft</Link></Button> : undefined}
      >
        {drafts.length === 0 ? (
          <EmptyState
            compact
            icon={<FileText />}
            title="Nothing drafted yet"
            body="Paste a job posting and CareerAgent tailors your resume to it, or writes a cover letter or a cold email. It all shows up here."
            action={<Button asChild variant="primary"><Link to="/drafts">Draft your first</Link></Button>}
          />
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {drafts.map((d) => (
              <li key={d.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3">
                <span className="text-muted-foreground" aria-hidden="true">{d.kind === 'cold_email' ? <Mail className="size-4" /> : <FileText className="size-4" />}</span>
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm font-medium text-foreground">{[d.company, d.title].filter(Boolean).join(' · ') || 'Untitled posting'}</p>
                  <p className="text-xs text-muted-foreground">{KIND_LABEL[d.kind] ?? d.kind} · saved {formatDate(d.savedAt)}</p>
                </div>
                <IconButton label="Open in Drafts" size="sm" onClick={() => open(d)}><Pencil /></IconButton>
                <IconButton label={d.kind === 'resume' ? 'Download PDF' : 'Download text'} size="sm" disabled={busy === d.key} onClick={() => download(d)}><Download /></IconButton>
                <IconButton label="Delete draft" size="sm" tone="danger" onClick={() => { (d.kind === 'linkedin_note' ? deleteNote : deleteDraft)(d.key); toast('Draft deleted', 'success'); }}><Trash2 /></IconButton>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <AccountResumes />
      <AccountDocuments />
    </Page>
  );
}
