import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Copy, Check, Sparkles, FileText, Mail, Download, RefreshCw, Upload, Columns2 } from 'lucide-react';
import { diffResumes } from '../lib/resumeDiff';
import { draftKey, getDraft, saveDraft } from '../lib/drafts';
import { Button } from '../components/ui/button';
import { Field, Input, Textarea, Select } from '../components/ui/field';
import { SegmentedControl } from '../components/ui/segmented';
import { Page, PageHeader } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { getStoredProfile } from '../lib/profileStorage';
import { sendExtensionMessage, type MaterialKind, type MaterialResult, type ResumeMeta } from '../lib/extensionBridge';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { addLog } from '../lib/logger';
import { cn } from '../lib/utils';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { BYOK_ENABLED, useAiGate } from '../lib/saas/flags';
import { IS_SELFHOSTED } from '../lib/mode';
import { get as apiGet, ndjson, postBlob } from '../lib/selfhosted/client';

const KINDS: Array<{ value: MaterialKind; label: string; title: string }> = [
  { value: 'resume', label: 'Tailored resume', title: 'Resume for this job' },
  { value: 'cover_letter', label: 'Cover letter', title: 'Cover letter' },
  { value: 'cold_email', label: 'Cold email', title: 'Cold email' },
];

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

function readContext(): { jobId?: string; company: string; title: string; description: string } | null {
  try {
    const raw = sessionStorage.getItem('careeragent_draft_context');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Template fallback for when the extension is not connected. Kept so the page works offline. */
function templateDraft(kind: MaterialKind, company: string, jobTitle: string) {
  const profile = getStoredProfile();
  const name = profile.firstName ? `${profile.firstName} ${profile.lastName}`.trim() : 'Candidate';
  const skills = profile.skills.length > 0 ? profile.skills.join(', ') : 'software engineering';
  const top3 = skills.split(', ').slice(0, 3).join(', ');
  if (kind === 'cover_letter') {
    return `Dear Hiring Team at ${company || 'your organization'},\n\nI am writing to express my interest in the ${jobTitle || 'open position'}. With my background in ${skills}, I have built reliable, high-throughput systems and delivered measurable product impact.\n\nReading the requirements, I was drawn to the team's focus on scalable architecture and engineering craft. In previous roles I have led system improvements, automated complex workflows and shipped on time with product and design partners.\n\nI would welcome the chance to discuss how my experience fits your goals. Thank you for your time.\n\nSincerely,\n${name}`;
  }
  if (kind === 'resume') {
    const exp = profile.experiences.map((e) => `### ${e.role} · ${e.company}\n${e.startDate || ''}${e.current ? ' – present' : e.endDate ? ` – ${e.endDate}` : ''}\n\n${e.description || ''}`).join('\n\n');
    const edu = profile.education.map((e) => `- ${e.degree} ${e.fieldOfStudy}, ${e.institution} ${e.graduationYear}`).join('\n');
    return `# ${name}\n${profile.headline || ''}\n${[profile.email, profile.phone, profile.location].filter(Boolean).join(' · ')}\n\n## Summary\n${profile.summary || ''}\n\n## Skills\n${skills}\n\n## Experience\n${exp}\n\n## Education\n${edu}`;
  }
  return `Hi [Name],\n\nI noticed you are hiring for a ${jobTitle || 'role'} at ${company || 'your team'} and wanted to reach out directly.\n\nI have deep experience with ${top3} and have followed ${company || 'your company'}'s recent engineering work with interest.\n\nWould you be open to a short call this week to see whether my background is a fit? Happy to share my resume and portfolio.\n\nBest regards,\n${name}`;
}

export function Drafts() {
  const [params] = useSearchParams();
  const ctx = readContext();
  const extension = useExtensionStatus();
  const toast = useToast();
  const [kind, setKind] = useState<MaterialKind>((params.get('kind') as MaterialKind) || 'resume');
  const [company, setCompany] = useState(params.get('company') || ctx?.company || '');
  const [jobTitle, setJobTitle] = useState(params.get('title') || ctx?.title || '');
  const [description, setDescription] = useState(ctx?.description || '');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const aiFeature = kind === 'resume' ? 'ai_tailor' : 'ai_drafts';
  const aiGate = useAiGate(aiFeature);
  const [copied, setCopied] = useState(false);
  const [pdf, setPdf] = useState<string | null>(null);
  const [compileLog, setCompileLog] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [view, setView] = useState<'preview' | 'source' | 'compare'>('preview');
  const [baseText, setBaseText] = useState<string | null>(null);
  const [basePdf, setBasePdf] = useState<string | null>(null);
  const [sideBySide, setSideBySide] = useState(false);
  const [changes, setChanges] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const key = draftKey(kind, ctx?.jobId, company, jobTitle);
  useEffect(() => {
    const d = getDraft(key);
    setOutput(d?.text ?? '');
    setPdf(d?.pdf ?? null);
    setChanges(d?.changes ?? []);
    setCompileLog(null);
    setSavedAt(d?.savedAt ?? null);
    setView(d?.pdf ? 'preview' : d ? 'source' : 'preview');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const persist = (text: string, pdfData: string | null, changeList: string[]) => {
    const now = new Date().toISOString();
    saveDraft({ key, jobId: ctx?.jobId, company, title: jobTitle, kind, text, pdf: pdfData, changes: changeList, savedAt: now });
    setSavedAt(now);
  };
  const [baseCompiling, setBaseCompiling] = useState(false);
  // Text resumes stored in the extension can be the base: a .tex one becomes the template, .md/.txt add facts.
  const [bases, setBases] = useState<ResumeMeta[]>([]);
  const [baseId, setBaseId] = useState('');
  useEffect(() => {
    if (!extension) return;
    let alive = true;
    sendExtensionMessage<ResumeMeta[]>({ action: 'list_resumes' }, 4000).then((list) => alive && setBases(list.filter((r) => r.kind !== 'pdf'))).catch(() => undefined);
    return () => { alive = false; };
  }, [extension]);
  const profile = getStoredProfile();
  const current = KINDS.find((k) => k.value === kind)!;
  const isResume = kind === 'resume';

  // Compare: the chosen base resume's source, or the plain profile facts when drafting from our template.
  useEffect(() => {
    setBasePdf(null);
    setSideBySide(false);
    if (!baseId || !extension) { setBaseText(null); return; }
    let alive = true;
    sendExtensionMessage<{ text?: string }>({ action: 'get_resume', payload: { id: baseId } }, 8000).then((r) => alive && setBaseText(r.text ?? null)).catch(() => alive && setBaseText(null));
    return () => { alive = false; };
  }, [baseId, extension]);
  const baseKind = bases.find((b) => b.id === baseId)?.kind;
  const compareAgainst = baseText ?? templateDraft('resume', company, jobTitle);
  const diff = useMemo(() => (isResume && output ? diffResumes(compareAgainst, output) : []), [isResume, output, compareAgainst]);
  const basePdfUrl = useMemo(() => (basePdf ? URL.createObjectURL(new Blob([Uint8Array.from(atob(basePdf), (c) => c.charCodeAt(0))], { type: 'application/pdf' })) : null), [basePdf]);
  useEffect(() => () => { if (basePdfUrl) URL.revokeObjectURL(basePdfUrl); }, [basePdfUrl]);
  const showSideBySide = async () => {
    setSideBySide(true);
    if (basePdf || !baseText || baseKind !== 'tex') return;
    setBaseCompiling(true);
    try {
      const res = await sendExtensionMessage<{ pdf: string | null }>({ action: 'compile_latex', payload: { tex: baseText } }, 300_000);
      setBasePdf(res.pdf);
    } catch {
      setBasePdf(null);
    } finally {
      setBaseCompiling(false);
    }
  };

  // One object URL per compiled PDF; revoked when it changes or the page unmounts.
  const pdfUrl = useMemo(() => (pdf ? URL.createObjectURL(new Blob([Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0))], { type: 'application/pdf' })) : null), [pdf]);
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);
  const profileThin = !profile.firstName && profile.experiences.length === 0 && profile.skills.length === 0;

  useEffect(() => {
    const k = params.get('kind') as MaterialKind | null;
    if (k && KINDS.some((x) => x.value === k)) setKind(k);
  }, [params]);

  // ── Selfhosted: the local FastAPI backend generates and typesets ──
  const [progress, setProgress] = useState<string[]>([]);
  const [serverResumes, setServerResumes] = useState<string[]>([]);
  useEffect(() => {
    if (!IS_SELFHOSTED) return;
    // The base defaults to the primary resume (the backend's own default: `primary` when it says, else the first).
    apiGet<{ resumes: string[]; primary?: string | null }>('/api/resumes')
      .then((r) => {
        const list = r.resumes || [];
        setServerResumes(list);
        setBaseId((b) => b || r.primary || list[0] || '');
      })
      .catch(() => undefined);
  }, []);

  /** Compile LaTeX to a PDF on the backend (pdflatex). Returns base64, or null with the log set. */
  const compileOnServer = async (tex: string): Promise<string | null> => {
    try {
      return await blobToBase64(await postBlob('/api/generate/on-demand/pdf', { latex_content: tex, company }));
    } catch (e) {
      setCompileLog(e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const generateOnServer = async () => {
    setBusy(true);
    setProgress([]);
    let failed: string | null = null;
    let tex = '';
    let done = false;
    try {
      // One pass returns all three materials; each is saved under its own draft key.
      await ndjson(
        '/api/generate/on-demand',
        { company, title: jobTitle, description, type: isResume ? 'resume' : 'cover_letter', resume: baseId || undefined },
        (msg) => {
          if (msg.status === 'progress' && msg.message) setProgress((p) => [...p, msg.message!]);
          else if (msg.status === 'error') failed = msg.message || 'Generation failed';
          else if (msg.status === 'success' && msg.data) {
            const byKind: Record<MaterialKind, string> = {
              resume: msg.data.tailored_resume || '',
              cover_letter: msg.data.cover_letter || '',
              cold_email: msg.data.cold_email || '',
            };
            tex = byKind.resume;
            done = true;
            const now = new Date().toISOString();
            for (const k of KINDS) {
              const text = byKind[k.value];
              if (text) saveDraft({ key: draftKey(k.value, ctx?.jobId, company, jobTitle), jobId: ctx?.jobId, company, title: jobTitle, kind: k.value, text, pdf: null, changes: [], savedAt: now });
            }
            setOutput(byKind[kind]);
            setSavedAt(now);
            setChanges([]);
            setView(isResume ? 'source' : 'preview');
          }
        },
      );
      // The backend can drop the stream mid-flight (a crash inside the generator
      // arrives as a clean EOF), so silence is a failure, not a success.
      if (failed) setError(failed);
      else if (!done) setError('The backend closed the stream before finishing. Check the server log under Settings → Run history & live logs.');
      else if (isResume && tex) {
        setProgress((p) => [...p, 'Typesetting the PDF with pdflatex...']);
        const b64 = await compileOnServer(tex);
        setPdf(b64);
        if (b64) setView('preview');
        persist(tex, b64, []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    if (extension && aiGate !== 'ok') return; // Enter in a field submits even when the button is gated.
    setError(null);
    setCopied(false);
    setPdf(null);
    setCompileLog(null);
    if (IS_SELFHOSTED) {
      await generateOnServer();
    } else if (extension) {
      setBusy(true);
      try {
        const res = await sendExtensionMessage<MaterialResult>({ action: 'generate_material', payload: { kind, baseResumeId: baseId || undefined, job: { title: jobTitle, company, description } } }, 300_000);
        setOutput(res.text);
        setPdf(res.pdf ?? null);
        setChanges(res.changes ?? []);
        setCompileLog(res.pdf ? null : res.log ?? null);
        persist(res.text, res.pdf ?? null, res.changes ?? []);
        setView(res.pdf ? 'preview' : 'source');
        addLog({
          endpoint: 'Extension background worker → your AI provider',
          action: `Draft: ${current.label}`,
          timestamp: new Date().toISOString(),
          status: 200,
          meta: res.meta,
          requestBody: { kind, company, title: jobTitle, description, profile: { name: `${profile.firstName} ${profile.lastName}`.trim(), skills: profile.skills.length, experiences: profile.experiences.length } },
          responseBody: { chars: res.text.length, pdfBytes: res.pdf ? Math.round((res.pdf.length * 3) / 4) : 0, compileLog: res.log, text: res.text },
        });
      } catch (e: unknown) {
        const m = e instanceof Error ? e.message : String(e);
        addLog({ endpoint: 'Extension background worker', action: `Draft: ${current.label}`, timestamp: new Date().toISOString(), status: 500, requestBody: { kind, company, title: jobTitle, description }, responseBody: { error: m } });
        setError(m === 'EXTENSION_TIMEOUT' ? 'The extension did not answer in time. Check your AI key in its settings.' : m);
      } finally {
        setBusy(false);
      }
    } else {
      { const t = templateDraft(kind, company, jobTitle); setOutput(t); persist(t, null, []); }
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      toast('Copied', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy', 'error');
    }
  };

  const download = () => {
    const name = `${(company || 'draft').replace(/[^\w-]+/g, '-')}-${kind.replace('_', '-')}.md`;
    const blob = new Blob([output], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  /** Turns pdfTeX's "File `x.sty' not found" into one plain sentence; the raw log stays underneath. */
  const explainLog = (log: string | null) => {
    const m = log?.match(/File `([^']+)' not found/);
    if (m) return `This resume needs ${m[1]}, which the extension's built-in TeX Live does not include. Use a template built on the bundled packages, or ask for it to be added.`;
    const u = log?.match(/Undefined control sequence\.\s*\n\s*l\.(\d+)\s+(\\\S+)/);
    if (u) return `Line ${u[1]}: ${u[2]} is not defined. Fix it in the LaTeX tab and recompile.`;
    return null;
  };

  const recompile = async () => {
    setCompiling(true);
    if (IS_SELFHOSTED) {
      setCompileLog(null);
      const b64 = await compileOnServer(output);
      setPdf(b64);
      if (b64) setView('preview');
      persist(output, b64, changes);
      setCompiling(false);
      return;
    }
    try {
      const res = await sendExtensionMessage<{ pdf: string | null; log?: string }>({ action: 'compile_latex', payload: { tex: output } }, 300_000);
      setPdf(res.pdf);
      setCompileLog(res.pdf ? null : res.log ?? 'LaTeX failed with no log.');
      if (res.pdf) setView('preview');
      persist(output, res.pdf, changes);
    } catch (e: unknown) {
      setCompileLog(e instanceof Error ? e.message : String(e));
    } finally {
      setCompiling(false);
    }
  };

  const saveFile = (data: Blob | string, name: string) => {
    const a = document.createElement('a');
    a.href = typeof data === 'string' ? data : URL.createObjectURL(data);
    a.download = name;
    a.click();
    if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const fileStem = `${(company || 'draft').replace(/[^\w-]+/g, '-')}-${kind.replace('_', '-')}`;

  const useForUploads = async () => {
    if (!pdf) return;
    try {
      await sendExtensionMessage({ action: 'save_resume', payload: { name: `${fileStem}.pdf`, type: 'application/pdf', data: pdf } });
      toast('The extension will upload this resume when a form asks for one', 'success');
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const submit = (
    <Button type="submit" variant="primary" disabled={busy || !description.trim()}>
      <Sparkles className={busy ? 'animate-pulse' : ''} />
      {busy ? 'Writing' : extension || IS_SELFHOSTED ? `Write ${current.label.toLowerCase()} with AI` : `Build ${current.label.toLowerCase()} from template`}
    </Button>
  );

  return (
    <Page width="wide">
      <PageHeader
        title="Drafts"
        description={
          IS_SELFHOSTED ? (
            <>
              Written by your local backend's Actor/Critic/Fixer pipeline, grounded in your resumes and{' '}
              <Link to="/profile#knowledge" className="text-primary-text underline-offset-2 hover:underline">
                knowledge base
              </Link>
              . One pass writes all three materials.
            </>
          ) : extension === false ? (
            <>
              The extension is not connected, so these are templates built from your profile.{' '}
              <Link to="/settings" className="text-primary-text underline-offset-2 hover:underline">
                Connect it
              </Link>{' '}
              to get drafts written by your AI for the specific posting.
            </>
          ) : (
            BYOK_ENABLED
              ? 'Written by your own AI key through the extension, from your profile and the posting. Edit before you send; nothing goes to CareerAgent servers.'
              : 'Written by AI from your profile and the posting. Each draft uses one AI credit. Edit before you send.'
          )
        }
      />
      {profileThin && !IS_SELFHOSTED && (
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
          {IS_SELFHOSTED && serverResumes.length > 0 && (
            <Field label="Base resume" hint="A .tex file keeps its layout; the AI rewrites it for this posting.">
              <Select value={baseId} onChange={(e) => setBaseId(e.target.value)}>
                <option value="">Knowledge base only</option>
                {serverResumes.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </Select>
            </Field>
          )}
          {extension && bases.length > 0 && (
            <Field label="Base" hint="Your own LaTeX resume keeps its layout; Markdown or text adds facts the profile may lack.">
              <Select value={baseId} onChange={(e) => setBaseId(e.target.value)}>
                <option value="">CareerAgent template</option>
                {bases.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Job description" hint={ctx?.description ? 'Filled from the posting you opened. Edit freely.' : 'Paste the posting. The more of it, the better the draft.'}>
            <Textarea rows={12} required value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {error && (
            <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {extension ? <UpgradeGate feature={aiFeature}>{submit}</UpgradeGate> : submit}
        </form>

        <div className="flex min-h-[420px] min-w-0 flex-col rounded-md border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
            <h2 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-base font-semibold text-foreground">
              {kind === 'cold_email' ? <Mail className="size-4 text-muted-foreground" /> : <FileText className="size-4 text-muted-foreground" />}
              {current.title}
              {savedAt && <span className="whitespace-nowrap text-xs font-normal text-muted-foreground">saved {new Date(savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
            </h2>
            {output && (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {isResume ? (
                  <>
                    {pdfUrl && (
                      <Button size="sm" variant="primary" onClick={() => saveFile(pdfUrl, `${fileStem}.pdf`)}>
                        <Download />
                        PDF
                      </Button>
                    )}
                    {pdf && extension && !IS_SELFHOSTED && (
                      <Button size="sm" onClick={useForUploads} title="Attach this PDF when the extension autofills an application">
                        <Upload />
                        Use for uploads
                      </Button>
                    )}
                    <Button size="sm" onClick={() => saveFile(new Blob([output], { type: 'application/x-tex' }), `${fileStem}.tex`)} title="LaTeX source">
                      <Download />
                      .tex
                    </Button>
                  </>
                ) : (
                  <Button size="sm" onClick={download} title="Markdown source">
                    <Download />
                    .md
                  </Button>
                )}
                <Button size="sm" onClick={copy}>
                  {copied ? <Check className="text-success" /> : <Copy />}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            )}
          </div>
          {isResume && output && !busy && (
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
              <SegmentedControl
                size="sm"
                ariaLabel="Resume view"
                value={view}
                onChange={setView}
                options={[
                  { value: 'preview', label: 'Preview' },
                  { value: 'source', label: 'LaTeX' },
                  { value: 'compare', label: 'Compare' },
                ]}
              />
              {view === 'compare' && baseKind === 'tex' && pdfUrl && (
                <Button size="sm" variant={sideBySide ? 'primary' : 'secondary'} onClick={sideBySide ? () => setSideBySide(false) : showSideBySide} disabled={baseCompiling}>
                  <Columns2 />
                  {baseCompiling ? 'Compiling base' : sideBySide ? 'Show changes' : 'Side by side'}
                </Button>
              )}
              {view === 'source' && (
                <Button size="sm" onClick={recompile} disabled={compiling || !(extension || IS_SELFHOSTED)}>
                  <RefreshCw className={compiling ? 'animate-spin' : ''} />
                  {compiling ? 'Compiling' : 'Recompile'}
                </Button>
              )}
            </div>
          )}
          {busy && IS_SELFHOSTED ? (
            <div className="flex-1 overflow-auto p-5" aria-busy="true" aria-live="polite">
              <ol className="space-y-2 text-sm">
                {progress.map((line, i) => (
                  <li key={i} className="flex gap-2">
                    <span aria-hidden="true" className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', i === progress.length - 1 ? 'animate-pulse bg-primary' : 'bg-success')} />
                    <span className={cn('min-w-0 whitespace-pre-wrap', i === progress.length - 1 ? 'text-foreground' : 'text-muted-foreground')}>{line}</span>
                  </li>
                ))}
                {progress.length === 0 && <li className="text-muted-foreground">Starting the local pipeline…</li>}
              </ol>
            </div>
          ) : busy ? (
            <div className="space-y-3 p-5" aria-busy="true">
              <div className="h-4 w-1/2 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-full animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-11/12 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-3/4 animate-pulse rounded-sm bg-muted" />
              <div className="h-3.5 w-5/6 animate-pulse rounded-sm bg-muted" />
            </div>
          ) : output && isResume && view === 'compare' ? (
            sideBySide ? (
              <div className="grid flex-1 grid-cols-2 gap-px bg-border">
                <div className="flex min-h-[720px] flex-col bg-card">
                  <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">Your resume</p>
                  {basePdfUrl ? <iframe title="Original resume" src={`${basePdfUrl}#toolbar=0&view=FitH`} className="flex-1 w-full bg-white" /> : <p className="m-auto p-6 text-sm text-muted-foreground">{baseCompiling ? 'Compiling your resume' : 'Your resume did not compile.'}</p>}
                </div>
                <div className="flex min-h-[720px] flex-col bg-card">
                  <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">Tailored for {company || 'this job'}</p>
                  {pdfUrl && <iframe title="Tailored resume" src={`${pdfUrl}#toolbar=0&view=FitH`} className="flex-1 w-full bg-white" />}
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-auto">
                {changes.length > 0 && (
                  <div className="border-b border-border px-4 py-3">
                    <p className="text-xs text-muted-foreground">What the AI says it changed</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-foreground">
                      {changes.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="sticky top-0 border-b border-border bg-card px-4 py-2 text-xs text-muted-foreground">
                  {baseText ? `Against ${bases.find((b) => b.id === baseId)?.name}` : 'Against the facts in your profile'} ·{' '}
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
              </div>
            )
          ) : output && isResume && view === 'preview' ? (
            pdfUrl ? (
              <iframe title="Resume preview" src={`${pdfUrl}#toolbar=0&view=FitH`} className="min-h-[720px] flex-1 w-full bg-white" />
            ) : (
              <div className="p-5 text-sm">
                {!extension && !IS_SELFHOSTED ? (
                  <>
                    <p className="font-medium text-foreground">Extension not connected</p>
                    <p className="mt-1 text-muted-foreground">The extension compiles LaTeX to PDF entirely in your browser to keep your data private. Connect it to see previews.</p>
                  </>
                ) : (
                  <>
                    <p className="font-medium text-destructive">LaTeX did not compile.</p>
                    <p className="mt-1 text-muted-foreground">{explainLog(compileLog) ?? 'Fix the source and recompile, or regenerate the draft.'}</p>
                    {compileLog && (
                      <Button size="sm" className="mt-3" onClick={() => navigator.clipboard.writeText(compileLog).then(() => toast('Log copied', 'success'))}>
                        <Copy />
                        Copy log
                      </Button>
                    )}
                    {compileLog && <pre className="mt-3 max-h-72 overflow-auto rounded-sm border border-border bg-muted p-3 font-mono text-xs leading-relaxed">{compileLog}</pre>}
                  </>
                )}
              </div>
            )
          ) : output ? (
            <>
              <Textarea aria-label={isResume ? 'LaTeX source' : 'Draft text'} value={output} onChange={(e) => setOutput(e.target.value)} className={cn('min-h-[380px] flex-1 rounded-none border-0 leading-relaxed focus:ring-0', isResume ? 'font-mono text-xs' : 'font-sans text-[15px]')} />
              {isResume && compileLog && (
                <div className="border-t border-border bg-muted">
                  <div className="flex items-center justify-between px-3 pt-2">
                    <span className="text-xs font-medium text-destructive">{explainLog(compileLog) ?? 'pdfTeX log'}</span>
                    <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(compileLog).then(() => toast('Log copied', 'success'))}>
                      <Copy />
                      Copy log
                    </Button>
                  </div>
                  <pre className="max-h-48 overflow-auto p-3 font-mono text-xs leading-relaxed text-destructive select-text">{compileLog}</pre>
                </div>
              )}
            </>
          ) : (
            <p className="m-auto max-w-xs p-6 text-center text-sm text-muted-foreground">
              {kind === 'resume' ? (IS_SELFHOSTED ? 'A one-page LaTeX resume reordered and reworded for this posting, typeset by pdflatex on your machine and built only from your resumes and knowledge base.' : 'A one-page LaTeX resume reordered and reworded for this posting, typeset by the extension and built only from facts in your profile.') : kind === 'cover_letter' ? 'A short, specific letter that names what in the posting matches your experience.' : 'A four-line note to a recruiter or hiring manager.'}
            </p>
          )}
        </div>
      </div>
    </Page>
  );
}
