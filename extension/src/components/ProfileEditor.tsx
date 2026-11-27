import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import type { CandidateProfile, ResumeMeta, WorkAuthorizationStatus } from '../types';
import { getProfile, saveProfile, listResumeMetas, addResume, removeResume } from '../lib/storage';
import { Button, Field, inputClass } from './ui';

const MAX_PDF = 5 * 1024 * 1024;
const AUTH: Array<[WorkAuthorizationStatus, string]> = [
  ['INDIAN_CITIZEN', 'Indian citizen'], ['US_CITIZEN', 'US citizen'], ['GREEN_CARD', 'Green card'], ['PERMANENT_RESIDENT', 'Permanent resident'],
  ['NEED_VISA_ABROAD', 'Need a visa (abroad)'], ['NEED_SPONSORSHIP', 'Need sponsorship'], ['STUDENT_VISA', 'Student visa'], ['OTHER', 'Other'],
];

const b64 = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * Your details and resume, kept in this browser. In CareerAgent (cloud) mode they come from the dashboard; with your own
 * server or key there is no dashboard link, so this is where autofill reads them from. Nothing here is sent anywhere
 * until you autofill (the provider you chose gets the AI parts only, see the note under "My AI key").
 */
export const ProfileEditor: React.FC = () => {
  const [p, setP] = React.useState<CandidateProfile | null>(null);
  const [resumes, setResumes] = React.useState<ResumeMeta[]>([]);
  const [saved, setSaved] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => { getProfile().then(setP); listResumeMetas().then(setResumes); }, []);
  if (!p) return null;
  const set = (patch: Partial<CandidateProfile>) => { setSaved(false); setP({ ...p, ...patch }); };
  const text = (k: keyof CandidateProfile) => (e: React.ChangeEvent<HTMLInputElement>) => set({ [k]: e.target.value } as Partial<CandidateProfile>);

  const upload = async (file: File | undefined) => {
    setErr(null);
    if (!file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return setErr('Choose a PDF file.');
    if (file.size > MAX_PDF) return setErr('The PDF must be under 5 MB.');
    setResumes(await addResume({ name: file.name.slice(0, 200), type: 'application/pdf', kind: 'pdf', size: file.size, data: b64(await file.arrayBuffer()), updatedAt: new Date().toISOString(), forUploads: true }));
  };

  return (
    <section className="space-y-2.5 rounded-lg border border-border bg-card p-3.5" aria-labelledby="profile">
      <h3 id="profile" className="text-xs font-medium text-foreground">Your details</h3>
      <p className="text-[11px] text-muted-foreground">Autofill reads these from this browser. They are not uploaded anywhere.</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="First name"><input className={inputClass} value={p.firstName} onChange={text('firstName')} autoComplete="given-name" /></Field>
        <Field label="Last name"><input className={inputClass} value={p.lastName} onChange={text('lastName')} autoComplete="family-name" /></Field>
      </div>
      <Field label="Email"><input className={inputClass} type="email" value={p.email} onChange={text('email')} autoComplete="email" /></Field>
      <Field label="Phone"><input className={inputClass} type="tel" value={p.phone} onChange={text('phone')} autoComplete="tel" /></Field>
      <Field label="Location" hint="City, country."><input className={inputClass} value={p.location} onChange={text('location')} /></Field>
      <Field label="LinkedIn"><input className={inputClass} value={p.linkedinUrl} onChange={text('linkedinUrl')} placeholder="https://linkedin.com/in/…" /></Field>
      <Field label="GitHub"><input className={inputClass} value={p.githubUrl} onChange={text('githubUrl')} /></Field>
      <Field label="Portfolio or website"><input className={inputClass} value={p.portfolioUrl} onChange={text('portfolioUrl')} /></Field>
      <Field label="Work authorization" hint="Left empty, work-authorization questions are skipped.">
        <select className={inputClass} value={p.workAuthorization} onChange={(e) => set({ workAuthorization: e.target.value as WorkAuthorizationStatus | '' })}>
          <option value="">Not set</option>
          {AUTH.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
      <label className="flex items-center justify-between gap-3 text-[13px] text-foreground">
        Needs visa sponsorship
        <input type="checkbox" className="size-4 accent-primary" checked={p.requiresSponsorship} onChange={(e) => set({ requiresSponsorship: e.target.checked })} />
      </label>
      <Field label="Headline"><input className={inputClass} value={p.headline ?? ''} onChange={text('headline')} placeholder="Backend engineer, 6 years" /></Field>
      <Field label="Current company"><input className={inputClass} value={p.currentCompany ?? ''} onChange={text('currentCompany')} /></Field>
      <Field label="Years of experience"><input className={inputClass} inputMode="decimal" value={p.totalYoe ?? ''} onChange={(e) => set({ totalYoe: e.target.value.replace(/[^\d.]/g, '').slice(0, 5) })} /></Field>
      <Field label="Skills" hint="Comma separated.">
        <input className={inputClass} value={(p.skills ?? []).join(', ')} onChange={(e) => set({ skills: e.target.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100) })} />
      </Field>
      <Field label="Resume text" hint="Plain text of your resume. Used to draft answers; with your own AI key it is sent to your provider when a draft needs it.">
        <textarea className={`${inputClass} h-28 py-2`} value={p.resumeText ?? ''} onChange={(e) => set({ resumeText: e.target.value.slice(0, 20_000) })} />
      </Field>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" onClick={async () => { await saveProfile({ ...p, updatedAt: new Date().toISOString() }); setSaved(true); }}>Save details</Button>
        {saved && <span role="status" className="flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="size-3.5" /> Saved</span>}
      </div>

      <div className="space-y-1.5 border-t border-border/60 pt-2.5">
        <label htmlFor="resume-pdf" className="text-xs font-medium text-foreground">Resume PDF to attach</label>
        <input id="resume-pdf" type="file" accept="application/pdf,.pdf" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} className="block w-full text-[11px] text-muted-foreground file:mr-2 file:h-8 file:cursor-pointer file:rounded-lg file:border file:border-input file:bg-card file:px-2.5 file:text-[13px] file:text-foreground" />
        {err && <p role="alert" className="text-[11px] text-destructive">{err}</p>}
        {resumes.filter((r) => r.kind === 'pdf').map((r) => (
          <p key={r.id} className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="truncate">{r.name}{r.forUploads ? ' (attached)' : ''}</span>
            <button type="button" className="ml-2 shrink-0 cursor-pointer underline hover:text-foreground" onClick={async () => setResumes(await removeResume(r.id))}>Remove</button>
          </p>
        ))}
      </div>
    </section>
  );
};
