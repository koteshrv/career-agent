import React from 'react';
import type { JobDetails } from '../types';
import { request, requestTab, BridgeError } from '../lib/messages';
import { getApplications, getProfile, saveApplications } from '../lib/storage';
import { CAREERAGENT_WEB_URL } from '../lib/api';
import { TONES, type Tone, CONNECT_LIMIT, DRAFT_KEY, NO_PROFILE, isLinkedInPeople, peopleSearchUrl, profileReady, withAsk, type NoteKind, type ReferralDraft } from '../lib/referral';
import { Button } from './ui';

/** LinkedIn's mark (lucide has none). */
const LinkedInMark: React.FC = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 shrink-0"><rect width="24" height="24" rx="4" fill="#0A66C2" /><path fill="#fff" d="M6.1 9.5h2.5V18H6.1V9.5zM7.35 5.5a1.45 1.45 0 110 2.9 1.45 1.45 0 010-2.9zM10.4 9.5h2.4v1.2c.4-.7 1.3-1.4 2.6-1.4 2.6 0 3.1 1.7 3.1 3.9V18H16v-4.3c0-1 0-2.3-1.4-2.3s-1.6 1.1-1.6 2.2V18h-2.6V9.5z" /></svg>
);

const KINDS: Array<{ id: NoteKind; label: string }> = [{ id: 'linkedin_note', label: 'Connection note' }, { id: 'referral', label: 'Message' }];

const load = async (): Promise<ReferralDraft | null> => (await chrome.storage.local.get(DRAFT_KEY))[DRAFT_KEY] ?? null;
const save = (d: ReferralDraft) => chrome.storage.local.set({ [DRAFT_KEY]: d });

/**
 * Ask for a referral: on a job page, find people at the company and draft the note; on a person's LinkedIn page, fill the
 * drafted note into LinkedIn's own box. Nothing is sent: the person reads it and presses Send.
 */
export const ReferralCard: React.FC<{ job: JobDetails; ai: boolean }> = ({ job, ai }) => {
  const onLinkedIn = isLinkedInPeople(job.url);
  const isJob = !job.unrecognised && !!job.company && !onLinkedIn;
  const [stored, setStored] = React.useState<ReferralDraft | null>(null);
  const [kind, setKind] = React.useState<NoteKind>('linkedin_note');
  const [tone, setTone] = React.useState<Tone>('warm');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const [asked, setAsked] = React.useState<string | null>(null); // the person just filled for, awaiting "I sent it"
  const [ready, setReady] = React.useState(true);
  React.useEffect(() => { load().then(setStored); getProfile().then((p) => setReady(profileReady(p))).catch(() => {}); }, []);

  // On a job page the draft counts only if it is for this job; on LinkedIn it is the last one made.
  const same = stored && stored.company === job.company && stored.title === job.title;
  const draft = isJob ? (same ? stored : null) : stored;
  const ctx = isJob ? job : draft;
  if (!isJob && !(onLinkedIn && draft)) return null;
  if (!ctx) return null;
  const text = draft?.[kind] ?? '';

  const edit = (value: string) => { const next = { title: ctx.title, company: ctx.company, url: ctx.url, ...(draft ?? {}), [kind]: value }; setStored(next); };
  const persist = () => { if (draft) save(draft); };

  const write = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await request<{ text: string }>({ type: 'AI_DRAFT_NOTE', kind, job: { title: job.title, company: job.company, description: job.description }, tone }, 90_000);
      const next = { ...(same && stored ? stored : { title: job.title, company: job.company, url: job.url }), [kind]: r.text };
      setStored(next); await save(next);
    } catch (e) {
      setMsg(e instanceof BridgeError ? e.message : 'Could not write the note. Try again.');
    } finally { setBusy(false); }
  };

  const fill = async () => {
    setMsg('');
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const r = tab?.id ? await requestTab<{ filled: boolean; name?: string; message: string }>(tab.id, { type: 'FILL_NOTE', text: text }) : null;
    if (!r?.ok) return setMsg('Reload the LinkedIn page and try again.');
    if (!r.data.filled) return setMsg(r.data.message);
    setAsked(r.data.name ?? '');
    setMsg('Filled. Read it, then press Send on LinkedIn yourself.');
  };

  const sent = async () => {
    const out = draft ? withAsk(await getApplications(), draft, asked ?? '') : null;
    if (out) await saveApplications(out);
    setAsked(null);
    setMsg(out ? 'Saved on this job in your pipeline: follow up in 5 days.' : 'Save the job to your pipeline to keep track of who you asked.');
  };

  return (
    <section className="space-y-2 rounded-lg border border-border bg-card p-3.5" aria-labelledby="referral-h">
      <h3 id="referral-h" className="flex items-center gap-1.5 text-xs font-medium text-foreground"><LinkedInMark /> Ask for a referral{ctx.company ? ` at ${ctx.company}` : ''}</h3>
      {isJob && (
        <Button size="sm" variant="secondary" full title={`Find people at ${ctx.company}`} onClick={() => chrome.tabs.create({ url: peopleSearchUrl(ctx.company) })}>
          <LinkedInMark /> <span className="min-w-0 truncate">Find people at {ctx.company}</span>
        </Button>
      )}
      <div role="radiogroup" aria-label="Note type" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
        {KINDS.map((k) => (
          <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} onClick={() => setKind(k.id)} className={`h-7 cursor-pointer rounded-md text-[12px] font-medium ${kind === k.id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>{k.label}</button>
        ))}
      </div>
      {isJob && ai && ready && (
        <div role="radiogroup" aria-label="Tone" className="flex flex-wrap gap-1">
          {TONES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={tone === t} onClick={() => setTone(t)} className={`h-6 cursor-pointer rounded-full border px-2.5 text-[11px] capitalize ${tone === t ? 'border-foreground text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>{t}</button>
          ))}
        </div>
      )}
      {text && (
        <>
          <textarea value={text} onChange={(e) => edit(e.target.value)} onBlur={persist} rows={kind === 'linkedin_note' ? 5 : 8} className="w-full resize-y rounded-lg border border-input bg-card p-2.5 text-[13px] text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30" aria-label="Note" />
          {kind === 'linkedin_note' && <p className={`text-right text-[11px] ${text.length > CONNECT_LIMIT ? 'text-destructive' : 'text-muted-foreground'}`}>{text.length}/{CONNECT_LIMIT}</p>}
        </>
      )}
      <div className="flex flex-wrap gap-1.5">
        {isJob && ai && ready && <Button size="sm" variant="secondary" disabled={busy} onClick={write}>{busy ? 'Writing…' : text ? 'Write again' : 'Write the note'}</Button>}
        {text && <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(text).then(() => setMsg('Copied.')).catch(() => {})}>Copy</Button>}
        {text && onLinkedIn && <Button size="sm" variant="primary" onClick={fill}>Fill on LinkedIn</Button>}
        {asked !== null && <Button size="sm" variant="secondary" onClick={sent}>I sent it</Button>}
      </div>
      {isJob && <a href={`${CAREERAGENT_WEB_URL}/drafts?kind=${kind}&company=${encodeURIComponent(job.company)}&title=${encodeURIComponent(job.title)}`} target="_blank" rel="noreferrer" className="block text-[11px] text-muted-foreground underline hover:text-foreground">More options on careeragent.fyi (emphasis, skills, cover letter)</a>}
      {isJob && !ai && <p className="text-[11px] text-muted-foreground">Add an AI key or sign in (Settings) to write the note.</p>}
      {isJob && ai && !ready && <p role="alert" className="text-[11px] text-destructive">{NO_PROFILE}</p>}
      {msg && <p role="status" className="text-[11px] text-muted-foreground">{msg}</p>}
      {isJob && !text && !msg && <p className="text-[11px] text-muted-foreground">Writes from your profile and this posting. Nothing is sent: you read it and press Send on LinkedIn yourself.</p>}
    </section>
  );
};
