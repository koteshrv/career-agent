import { useState } from 'react';
import { Button } from '../components/ui/button';
import { confirmDialog } from '../components/ui/confirm';
import { Field, Input } from '../components/ui/field';
import { useToast } from '../components/ui/toast';
import {
  adminDeleteJob, adminHideCompany, adminHideJob, adminJob, adminUnhideCompany, adminUnhideJob, type AdminJob,
} from './api';
import { Err, Pill, errText, num, when } from './AdminKit';

export function AdminJobs() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <JobLookup />
      <CompanyHide />
    </div>
  );
}

function JobLookup() {
  const toast = useToast();
  const [key, setKey] = useState('');
  const [job, setJob] = useState<AdminJob | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Look up a job</h2>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setJob(null); void act('find', async () => setJob((await adminJob(key.trim())).job)); }}>
        <Input aria-label="Job id or URL" placeholder="Job id (UUID) or posting URL" value={key} onChange={(e) => setKey(e.target.value)} required />
        <Button type="submit" variant="primary" loading={busy === 'find'}>Find</Button>
      </form>
      <Err>{error}</Err>
      {job && (
        <div className="space-y-3 rounded-md border border-border bg-card p-4 text-sm">
          <div className="min-w-0">
            <p className="break-words font-semibold text-foreground">{job.title}</p>
            <p className="text-muted-foreground">{job.company}{job.location ? ` · ${job.location}` : ''}</p>
            <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{job.id}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Pill tone={job.status === 'active' ? 'ok' : 'muted'}>{job.status}</Pill>
            {job.hidden_reason ? <Pill tone="bad">hidden: {job.hidden_reason}{job.hidden_note ? ` (${job.hidden_note})` : ''}</Pill> : <Pill>visible</Pill>}
            {job.is_flagged && <Pill tone="bad">flagged</Pill>}
            {job.reports > 0 && <Pill tone="warn">{job.reports} reports</Pill>}
            {job.embedded != null && <Pill>{job.embedded ? 'embedded' : 'not embedded'}</Pill>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
            {[['Source', job.ats_provider ?? '-'], ['Description', `${num(job.description_chars)} chars`], ['Posted', when(job.posted_at)], ['First seen', when(job.created_at)], ['Verified', when(job.last_verified_at)]].map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
          <p className="break-all"><a href={job.apply_url ?? job.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">{job.apply_url ?? job.url}</a></p>
          {job.hidden_reason ? (
            <Button size="sm" loading={busy === 'unhide'} onClick={() => act('unhide', async () => { setJob((await adminUnhideJob(job.id)).job); toast('Job is visible again', 'success'); })}>Unhide</Button>
          ) : (
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void act('hide', async () => { setJob((await adminHideJob(job.id, reason)).job); setReason(''); toast('Job hidden', 'success'); }); }}>
              <Input aria-label="Reason for hiding" placeholder="Reason (required)" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button type="submit" loading={busy === 'hide'}>Hide</Button>
            </form>
          )}
          <Button size="sm" variant="danger" loading={busy === 'delete'} onClick={async () => {
            if (!await confirmDialog(`Delete "${job.title}" permanently?`, 'Delete')) return;
            void act('delete', async () => { await adminDeleteJob(job.id); setJob(null); toast('Job deleted', 'success'); });
          }}>Delete job</Button>
        </div>
      )}
    </section>
  );
}

function CompanyHide() {
  const toast = useToast();
  const [company, setCompany] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<{ company: string; count: number; sample: { id: string; title: string }[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  };

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Hide a company</h2>
      <p className="text-sm text-muted-foreground">Hides every active posting of one company (exact name, any case). Preview first.</p>
      <form className="space-y-2" onSubmit={(e) => {
        e.preventDefault();
        void act('preview', async () => {
          const r = await adminHideCompany(company.trim(), reason, true);
          setPreview({ company: company.trim(), count: r.count, sample: r.sample ?? [] });
        });
      }}>
        <Field label="Company"><Input required value={company} onChange={(e) => { setCompany(e.target.value); setPreview(null); }} /></Field>
        <Field label="Reason"><Input required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Button type="submit" loading={busy === 'preview'}>Preview</Button>
      </form>
      <Err>{error}</Err>
      {preview && (
        <div className="space-y-2 rounded-md border border-border bg-card p-4 text-sm" role="status">
          <p><strong className="tabular-nums">{num(preview.count)}</strong> visible postings at {preview.company} would be hidden.</p>
          {preview.sample.length > 0 && <ul className="list-disc pl-5 text-muted-foreground">{preview.sample.map((s) => <li key={s.id} className="break-words">{s.title}</li>)}</ul>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" disabled={preview.count === 0} loading={busy === 'hide'} onClick={() => act('hide', async () => {
              const r = await adminHideCompany(preview.company, reason, false);
              toast(`Hid ${r.count} postings`, 'success');
              setPreview(null);
            })}>Hide {num(preview.count)}</Button>
            <Button size="sm" loading={busy === 'unhide'} onClick={() => act('unhide', async () => {
              const r = await adminUnhideCompany(preview.company);
              toast(`Restored ${r.count} admin-hidden postings`, 'success');
            })}>Restore admin-hidden</Button>
          </div>
        </div>
      )}
    </section>
  );
}
