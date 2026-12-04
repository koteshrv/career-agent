import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AiWorking } from '../components/AiWorking';
import { Copy, Check, Sparkles, FileText, Mail, Download, Upload, CloudUpload, UserRound, FileCode, Loader2, Pencil, ChevronUp, MoreHorizontal } from 'lucide-react';
import { draftKey, getDraft, saveDraft } from '../lib/drafts';
import { Button } from '../components/ui/button';
import { Field, Input, Select, Textarea } from '../components/ui/field';
import { SegmentedControl } from '../components/ui/segmented';
import { Page, PageHeader } from '../components/ui/page';
import { useToast } from '../components/ui/toast';
import { getStoredProfile, useProfileReadyForAi } from '../lib/profileStorage';
import { ResumeFirst } from '../components/ResumeFirst';
import { SampleResumeWarning } from '../components/SampleResumeWarning';
import { ResumeHint } from '../components/ResumeHint';
import { getNote, saveNote } from '../lib/linkedinNotes';
import { sendExtensionMessage, type MaterialKind } from '../lib/extensionBridge';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { addLog } from '../lib/logger';
import { UpgradeGate } from '../components/billing/UpgradeGate';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { useAiGate } from '../lib/saas/flags';
import { BETA_FREE } from '../lib/beta';
import { aiError, draftWithAi, tailorResume } from '../lib/saas/ai';
import { MatchEvidence } from '../components/MatchEvidence';
import { ApiError, saas, type TailorWarning } from '../lib/saas/client';
import { fetcher, type JobDetailResponse } from '../lib/api';
import { DraftControls, type DraftUi } from '../components/DraftControls';
import { optionsBody, readRemembered, writeRemembered } from '../lib/draftOptions';
import { TemplatePicker } from '../components/TemplateGallery';
import { parseResumeDraft, personalDetails, profileResume, resumeText, TEMPLATES, type ResumeTemplate, type TailoredResume, type TailorEdit } from '../lib/tailoredResume';
import { BASE_ACCEPT, baseName, baseReady, isTexBase, structureBase, supportsBases, typeLabel, uploadBase } from '../lib/resumeBases';
import { ResumeEditor, ResumePreview, TailorChanges, AtsCheckPanel } from '../components/ResumeEditor';
import { track } from '../lib/track';
import { useCreditWeights, useDocuments, useResumes } from '../lib/saas/hooks';
import { credits as fmtCredits } from '../lib/saas/limits';
import { ResumeChat } from '../components/ResumeChat';
import { PdfPages } from '../components/PdfPages';
import { prettyCompany, prettyTitle } from '../lib/displayText';
import { Popover } from '../components/ui/popover';
import { IconButton } from '../components/ui/icon-button';
import { cn } from '../lib/utils';
import { newChat, parseChat, type ChatDraft, type DraftChat } from '../lib/resumeChat';

// The LinkedIn note is not a synced draft kind (the extension and the account know four), so it is never saved.
type Tab = MaterialKind | 'linkedin_note';
const KINDS: Array<{ value: Tab; label: string; title: string }> = [
  { value: 'resume', label: 'Tailored resume', title: 'Resume for this job' },
  { value: 'cover_letter', label: 'Cover letter', title: 'Cover letter' },
  { value: 'cold_email', label: 'Cold email', title: 'Cold email' },
  { value: 'referral', label: 'Referral', title: 'Referral request' },
  { value: 'linkedin_note', label: 'LinkedIn note', title: 'LinkedIn connection note' },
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
const isTex = (text: string) => /\\begin\s*\{document\}/.test(text);
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const wideScreen = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;

// The look and the personal lines are the user's choice across jobs: remembered in this browser.
const LOOK_KEY = 'careeragent_resume_look';
function readLook(): { template: ResumeTemplate; details: string[] } {
  try {
    const v = JSON.parse(localStorage.getItem(LOOK_KEY) || 'null');
    return { template: TEMPLATES.some((t) => t.value === v?.template) ? v.template : 'classic', details: Array.isArray(v?.details) ? v.details : [] };
  } catch {
    return { template: 'classic', details: [] };
  }
}
const writeLook = (look: { template: ResumeTemplate; details: string[] }) => {
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look));
  } catch { /* private mode: not remembered */ }
};

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
const fromBase64 = (b64: string) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'application/pdf' });

type View = 'changes' | 'edit' | 'preview';

// The edit list, refused suggestions, notes and warnings of a tailored draft are not in the account's drafts (their
// schema only has the one-line `changes`), so they are kept in this browser, per draft key, to show again on reopening.
// The chat beside the draft (its token, edits left, turns and undo points) is kept here too: the account's drafts
// schema drops unknown fields, so it stays on this device.
interface TailorMeta { edits: TailorEdit[]; rejected: string[]; notes: string[]; warnings: TailorWarning[]; opts?: Pick<DraftUi, 'mode' | 'tone' | 'emphasis' | 'addSkills' | 'note' | 'extra'>; chat?: DraftChat }
const META = 'ca_tailor_meta:';
const readMeta = (key: string): TailorMeta | null => { try { return JSON.parse(localStorage.getItem(META + key) ?? 'null'); } catch { return null; } };
const writeMeta = (key: string, m: TailorMeta) => { try { localStorage.setItem(META + key, JSON.stringify(m)); } catch { /* storage unavailable: shown this once only */ } };

export function Drafts() {
  const weights = useCreditWeights();
  const [params] = useSearchParams();
  const jobParam = params.get('job');
  const rawCtx = readContext();
  const ctx = jobParam && rawCtx?.jobId !== jobParam ? null : rawCtx;
  const postingId = jobParam ?? ctx?.jobId ?? null;
  const extension = useExtensionStatus();
  const toast = useToast();
  const [kind, setKind] = useState<Tab>(KINDS.some((k) => k.value === params.get('kind')) ? (params.get('kind') as Tab) : 'resume');
  const [company, setCompany] = useState(params.get('company') || ctx?.company || '');
  const [jobTitle, setJobTitle] = useState(params.get('title') || ctx?.title || '');
  const [description, setDescription] = useState(ctx?.description || '');
  // How the draft should read. Tone and emphasis are remembered in this browser; skills, note and extra belong to this posting.
  const [ui, setUi] = useState<DraftUi>(() => ({ ...readRemembered(), addSkills: [], mode: 'polish', note: '', extra: '' }));
  const setOptions = (next: DraftUi) => { setUi(next); writeRemembered({ tone: next.tone, emphasis: next.emphasis }); };
  // A link from the weekly digest (/drafts?job=<id>): the posting is fetched and filled in, unless one is already there.
  // Opening a saved draft passes its job in the context with no description: the posting is fetched again so it sits beside the result.
  useEffect(() => {
    if (!postingId || !/^[0-9a-f-]{36}$/i.test(postingId) || (ctx?.jobId === postingId && ctx.description)) return;
    let live = true;
    (fetcher(`/v1/jobs/${postingId}`) as Promise<JobDetailResponse>).then((r) => {
      if (!live || !r.job) return;
      setCompany((c) => c || r.job.company || '');
      setJobTitle((t) => t || r.job.title || '');
      setDescription((d) => d || (r.job.description || r.job.cleaned_description || r.job.raw_description || '').slice(0, 8000));
    }).catch(() => { /* the form stays empty: paste the posting */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postingId]);
  // Letters and emails are text; a tailored resume is the structured JSON, or the user's own LaTeX, tailored.
  const [output, setOutput] = useState('');
  const [resume, setResume] = useState<TailoredResume | null>(null);
  const [tex, setTex] = useState<string | null>(null);
  // Bumped when a different resume loads, so the editor drops its local text.
  const [resumeVersion, setResumeVersion] = useState(0);
  const [edits, setEdits] = useState<TailorEdit[]>([]);
  const [changes, setChanges] = useState<string[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<TailorWarning[]>([]);
  const [busy, setBusy] = useState(false);
  const [stages, setStages] = useState<string[]>([]); // real steps the API reports while it tailors
  const [error, setError] = useState<string | null>(null);
  const aiGate = useAiGate('ai_drafts');
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // A PDF from before JSON resumes: it still downloads, there is nothing to edit.
  const [legacyPdf, setLegacyPdf] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  // Which of the new routes this API does not have yet (web can deploy before the API).
  const [missing, setMissing] = useState<{ tailor?: boolean; render?: boolean }>({});
  const [view, setView] = useState<View>('changes');
  // Once a draft exists the job form folds to one line, and the AI chat can open beside the draft (never both on lg).
  const [chat, setChat] = useState<DraftChat | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const resultPanel = useRef<HTMLDivElement>(null);
  const [formOpen, setFormOpen] = useState(false);
  const foldedBar = useRef<HTMLDivElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [look, setLookState] = useState(readLook);
  const setLook = (next: Partial<typeof look>) => setLookState((l) => {
    const v = { ...l, ...next };
    writeLook(v);
    return v;
  });

  // The base: a stored resume (the default preselected) or the profile.
  const resumes = useResumes();
  const bases = (resumes.data?.resumes ?? []).filter(supportsBases);
  const [baseId, setBaseId] = useState<string>('');
  const chosen = bases.find((r) => r.id === baseId);
  const [baseBusy, setBaseBusy] = useState<string | null>(null);
  const [baseError, setBaseError] = useState<{ id: string; message: string } | null>(null);
  useEffect(() => {
    if (!baseId && resumes.data) setBaseId(bases.find((r) => r.is_primary)?.id ?? 'profile');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumes.data, baseId]);

  const key = draftKey(kind as MaterialKind, postingId ?? undefined, company, jobTitle);
  const isResume = kind === 'resume';
  useEffect(() => {
    const d = kind === 'linkedin_note' ? getNote(key) : getDraft(key);
    const r = isResume && d ? parseResumeDraft(d.text) : null;
    const t = isResume && d && !r && isTex(d.text) ? d.text : null;
    setOutput(isResume ? '' : d?.text ?? '');
    setResume(r);
    setTex(t);
    setResumeVersion((v) => v + 1);
    const m = r || t ? readMeta(key) : null; // what tailoring said about this draft (kept on this device)
    setEdits(m?.edits ?? []);
    setRejected(m?.rejected ?? []);
    setNotes(m?.notes ?? []);
    setWarnings(m?.warnings ?? []);
    if (m?.opts) setUi((u) => ({ ...u, ...m.opts })); // the options this draft was made with
    setChat(parseChat(m?.chat));
    setChatOpen(wideScreen()); // beside the draft from lg; a sheet over it on phones, so closed there
    setFormOpen(false);
    setLegacyPdf(isResume && !r && !t && d && 'pdf' in d ? d.pdf ?? null : null);
    setChanges(d && 'changes' in d ? d.changes ?? [] : []);
    setSavedAt(d?.savedAt ?? null);
    if (d && 'baseId' in d && d.baseId) setBaseId(d.baseId);
    setView(r || t ? 'preview' : 'changes');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const persist = (text: string, changeList: string[]) => {
    const now = new Date().toISOString();
    if (kind === 'linkedin_note') {
      saveNote({ key, jobId: postingId ?? undefined, company, title: jobTitle, kind, text, savedAt: now });
      return setSavedAt(now);
    }
    saveDraft({ key, jobId: postingId ?? undefined, company, title: jobTitle, kind, text, pdf: null, changes: changeList, ...(isResume ? { baseId } : {}), savedAt: now });
    setSavedAt(now);
  };
  const profile = getStoredProfile();
  const current = KINDS.find((k) => k.value === kind)!;
  const needsResume = !useProfileReadyForAi() && aiGate === 'ok' && !(isResume && chosen && baseReady(chosen));

  useEffect(() => {
    const k = params.get('kind') as Tab | null;
    if (k && KINDS.some((x) => x.value === k)) setKind(k);
  }, [params]);

  // What renders: the tailored resume in the chosen look, with the personal lines the user ticked.
  const details = personalDetails(profile);
  const rendered = useMemo<TailoredResume | null>(
    () => (resume ? { ...resume, template: look.template, details: details.filter((d) => look.details.includes(d.key)).map((d) => d.line) } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resume, look]
  );

  // One cached PDF for what is on screen; any edit, template or detail change makes it stale.
  const pdfKey = tex ?? (rendered ? JSON.stringify(rendered) : '');
  const pdfCache = useRef<{ key: string; blob: Blob } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [queuedChat, setQueuedChat] = useState<{ id: number; text: string } | null>(null);
  const queuedId = useRef(1);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const loadResult = (r: TailoredResume | null, t: string | null, changeList: string[], next: View = 'preview') => {
    setResume(r);
    setTex(t);
    setResumeVersion((v) => v + 1);
    setLegacyPdf(null);
    setChanges(changeList);
    setView(next);
    persist(t ?? JSON.stringify(r), changeList);
  };
  const editResume = (r: TailoredResume) => {
    setResume(r);
    persist(JSON.stringify(r), changes);
  };
  const editTex = (t: string) => {
    setTex(t);
    persist(t, changes);
  };
  const editOutput = (text: string) => {
    setOutput(text);
    persist(text, changes);
  };
  const saveChat = (c: DraftChat | null) => {
    setChat(c);
    writeMeta(key, { edits: [], rejected: [], notes: [], warnings: [], ...readMeta(key), chat: c ?? undefined });
  };
  // A chat turn (or its undo) changed the draft: shown, saved and typeset like an edit in the editor.
  const applyChat = (c: DraftChat, next?: ChatDraft) => {
    saveChat(c);
    if (!next) return;
    if ('resume' in next) setResume(next.resume);
    else setTex(next.tex);
    setResumeVersion((v) => v + 1);
    persist('resume' in next ? JSON.stringify(next.resume) : next.tex, changes);
  };
  const fromProfile = () => {
    saveChat(null);
    setError(null);
    setEdits([]);
    setRejected([]);
    setNotes([]);
    loadResult(profileResume(profile), null, []);
  };

  const prepareBase = async (how: 'profile' | 'ai') => {
    if (!chosen) return;
    setBaseBusy(how);
    setBaseError(null);
    try {
      await structureBase(chosen.id, how, profile);
      await resumes.mutate();
      toast(how === 'profile' ? 'Filled from your profile. You can tailor it now.' : 'Read with AI. You can tailor it now.', 'success');
    } catch (e) {
      const { message, upgrade } = aiError(e);
      if (upgrade) setUpgradeOpen(true);
      else setBaseError({ id: chosen.id, message });
    } finally {
      setBaseBusy(null);
    }
  };
  // A PDF, Word or text base with no sections yet is read once by AI as soon as it is chosen (an older upload gets this
  // on first open); the two buttons stay for a retry or the profile instead, and a failure says why.
  const autoRead = useRef(new Set<string>());
  useEffect(() => {
    if (!chosen || !isResume || baseReady(chosen) || baseBusy || autoRead.current.has(chosen.id)) return;
    autoRead.current.add(chosen.id);
    void prepareBase('ai');
  }, [chosen, isResume, baseBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  const uploadNewBase = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBaseBusy('upload');
    try {
      const { resume: stored } = await uploadBase(file);
      await resumes.mutate();
      setBaseId(stored.id);
      toast(`Kept ${file.name} as a resume in your account`, 'success');
    } catch (err) {
      toast(say(err), 'error');
    } finally {
      setBaseBusy(null);
    }
  };

  const generate = async () => {
    if (aiGate !== 'ok' || needsResume) return; // Enter in a field submits even when the button is gated.
    if (isResume && chosen && !baseReady(chosen)) return;
    setError(null);
    setCopied(false);
    setBusy(true);
    setStages([]);
    // The progress shows at the top of the draft panel: bring it into view when the button is far below it.
    requestAnimationFrame(() => {
      const el = resultPanel.current;
      const top = el?.getBoundingClientRect().top ?? 0;
      if (el && (top < 0 || top > window.innerHeight - 160)) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    const job = { title: jobTitle, company, description: description.slice(0, 8000) };
    // The chat token is bound to the job: the chat sends back exactly what tailoring was given.
    const jobRef = { ...(postingId && /^[0-9a-f-]{36}$/i.test(postingId) ? { job_id: postingId } : {}), job };
    const endpoint = isResume ? 'POST /v1/ai/tailor' : 'POST /v1/ai/draft';
    try {
      if (isResume) {
        const res = await tailorResume({ ...jobRef, profile, ...optionsBody(ui), ...(chosen ? { resumeId: chosen.id } : { base: profileResume(profile) }) }, (m) => setStages((s) => [...s, m]));
        track('resume_build', { action: 'tailor' });
        setEdits(res.edits ?? []);
        setRejected(res.rejected ?? res.dropped ?? []);
        setNotes(res.notes ?? []);
        setWarnings(res.warnings ?? []);
        const fresh = newChat(res, jobRef);
        setChat(fresh);
        setChatOpen(wideScreen());
        setFormOpen(false);
        requestAnimationFrame(() => workspace.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })); // the form folded away under the reader
        writeMeta(key, { edits: res.edits ?? [], rejected: res.rejected ?? res.dropped ?? [], notes: res.notes ?? [], warnings: res.warnings ?? [], opts: { mode: ui.mode, tone: ui.tone, emphasis: ui.emphasis, addSkills: ui.addSkills, note: ui.note, extra: ui.extra }, ...(fresh ? { chat: fresh } : {}) });
        loadResult(res.resume ?? null, res.tex ?? null, res.changes ?? [], res.edits?.length ? 'changes' : 'preview'); // a fresh tailor opens on what changed
        addLog({ endpoint, action: 'Draft: Tailored resume', timestamp: new Date().toISOString(), status: 200, requestBody: { company, title: jobTitle, base: chosen ? typeLabel(chosen) : 'profile' }, responseBody: { edits: res.edits?.length ?? res.changes.length, rejected: res.rejected?.length ?? 0, creditsLeft: res.creditsLeft } });
      } else {
        const res = await draftWithAi({ kind, job, profile, ...optionsBody(ui) });
        setOutput(res.text);
        setChanges([]);
        persist(res.text, []);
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

  const plainText = isResume ? (tex ?? (rendered ? resumeText(rendered) : '')) : output;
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
  const ensurePdf = async (quiet = false): Promise<Blob | null> => {
    if (legacyPdf) return fromBase64(legacyPdf);
    if (pdfCache.current?.key === pdfKey) return pdfCache.current.blob;
    if (!tex && !rendered) return null;
    setRendering(true);
    try {
      const blob = tex ? await saas().renderLatex(tex) : await saas().renderResume(rendered!);
      pdfCache.current = { key: pdfKey, blob };
      return blob;
    } catch (e) {
      if (notOnServer(e)) setMissing((m) => ({ ...m, render: true }));
      else if (quiet) setPreviewError(say(e));
      else toast(say(e), 'error');
      return null;
    } finally {
      setRendering(false);
    }
  };
  const downloadPdf = async () => {
    const blob = await ensurePdf();
    if (blob) {
      track('resume_build', { action: 'pdf' });
      saveFile(blob, `${fileStem}.pdf`);
    }
  };
  const downloadTex = async () => {
    try {
      const blob = tex ? new Blob([tex], { type: 'application/x-tex' }) : await saas().renderResume(rendered!, 'tex');
      saveFile(blob, `${fileStem}.tex`);
    } catch (e) {
      toast(say(e), 'error');
    }
  };

  // The Preview tab shows the real PDF, typeset again whenever what it shows changed.
  useEffect(() => {
    if (view !== 'preview' || !isResume || missing.render) return;
    let live = true;
    setPreviewError(null);
    void ensurePdf(true).then((blob) => {
      if (live && blob) setPreviewUrl(URL.createObjectURL(blob));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pdfKey, isResume, missing.render]);

  // Signed in on an API with /v1/documents, the PDF can be kept in the account (My documents): one version per
  // save, linked to the job and to the base resume it came from.
  const documents = useDocuments();
  const [keeping, setKeeping] = useState(false);
  const keepInAccount = async () => {
    setKeeping(true);
    try {
      const file = await ensurePdf();
      if (!file) return;
      await saas().uploadDocument({ file, filename: `${fileStem}.pdf`, kind: 'tailored_resume', company: company || undefined, title: jobTitle || undefined, jobId: postingId ?? undefined, resumeId: chosen?.id });
      await documents.mutate();
      toast('Saved to your account, under My documents', 'success');
    } catch (e) {
      toast(say(e), 'error');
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
      toast(say(e), 'error');
    }
  };

  const baseBlocked = isResume && chosen && !baseReady(chosen);
  const cost = isResume ? weights.tailor : weights.draft;
  const submit = (
    <Button type="submit" variant="primary" disabled={!description.trim() || Boolean(baseBlocked)} loading={busy}>
      {!busy && <Sparkles />}
      {busy ? (isResume ? 'Tailoring…' : 'Writing…') : isResume ? 'Tailor resume with AI' : `Write ${current.label.toLowerCase()} with AI`}
      {!busy && !BETA_FREE && aiGate === 'ok' && <span className="font-normal opacity-80">· {fmtCredits(cost)} credit{cost === 1 ? '' : 's'}</span>}
    </Button>
  );
  const hasResult = Boolean(resume || tex);
  const hasOutput = isResume ? hasResult || !!legacyPdf : !!output;
  const folded = isResume && hasResult && !formOpen;
  const chatDraft: ChatDraft | null = resume ? { resume } : tex !== null ? { tex } : null;
  const canChat = isResume && Boolean(chat && chatDraft);
  const openChat = (open: boolean) => { setChatOpen(open); if (open) setFormOpen(false); };
  // The workspace fills the visible page below its own top on large screens, so the pages and the chat scroll inside
  // it. The page scrolls in the app shell's own container (not the window): measured against that, not assumed.
  const [wsHeight, setWsHeight] = useState(0);
  useLayoutEffect(() => {
    const el = workspace.current;
    const scroller = el?.closest<HTMLElement>('.overflow-y-auto');
    if (!folded || !el || !scroller) return;
    const measure = () => {
      const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setWsHeight(Math.round(scroller.clientHeight - offset - 20));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [folded]);

  return (
    <Page width="full">
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      {folded
        ? <h1 className="sr-only">Drafts</h1>
        : <PageHeader title="Drafts" description={isResume ? 'A tailored copy of the resume you pick, for one posting.' : 'Written by AI from your profile and the posting.'} className="mb-4" />}

      {isResume && hasResult && formOpen && (
        <div ref={foldedBar} className="mb-4 flex scroll-mt-4 flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-border bg-card py-1.5 pl-4 pr-1.5 text-sm">
          <p className="min-w-0 flex-1 truncate text-muted-foreground">
            Draft for <span className="text-foreground">{jobTitle || 'this posting'}</span>{company && <> at <span className="text-foreground">{company}</span></>}
          </p>
          <Button size="sm" variant="ghost" onClick={() => { setFormOpen(!formOpen); if (!formOpen) setChatOpen(false); }} aria-expanded={formOpen}>
            {formOpen ? <ChevronUp /> : <Pencil />}
            {formOpen ? 'Hide the job form' : <><span className="sm:hidden">Edit job</span><span className="max-sm:hidden">Edit job or tailor again</span></>}
          </Button>
        </div>
      )}
      <div
        ref={workspace}
        style={folded && wsHeight > 0 ? ({ '--ws-h': `${wsHeight}px` } as React.CSSProperties) : undefined}
        className={folded
          ? cn('grid scroll-mt-4 grid-cols-1 gap-4 lg:h-[var(--ws-h,calc(100dvh-6rem))] lg:min-h-[560px] lg:grid-rows-[minmax(0,1fr)]', canChat && chatOpen && 'lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] xl:grid-cols-[minmax(0,1fr)_420px]')
          : 'grid grid-cols-1 gap-6 lg:grid-cols-[minmax(340px,2fr)_minmax(0,3fr)]'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            generate();
          }}
          className={cn('min-w-0 space-y-4', folded && 'hidden')}
        >
          <ResumeHint to="/profile#resume" message="Add your resume to start drafting with AI." actionLabel="Add resume" />
          <p className="max-w-prose text-sm text-muted-foreground">
            {isResume
            ? 'AI tailors a copy of the resume you pick: it moves your most relevant bullets and skills up and rewords a few in the posting’s terms. Your resume itself never changes, nothing is left out, and every edit is checked against what your resume says.' + (BETA_FREE ? '' : ` Tailoring uses ${fmtCredits(weights.tailor)} AI credit${weights.tailor === 1 ? '' : 's'}, and asking the AI for changes to that draft is included; the PDF is free.`)
            : (BETA_FREE ? '' : `Each draft uses ${fmtCredits(weights.draft)} AI credit${weights.draft === 1 ? '' : 's'}. `) + 'Edit before you send.'}
          </p>
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">What to draft</p>
            <SegmentedControl ariaLabel="Material" className="flex-wrap overflow-visible" value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
          </div>
          {isResume && (
            <div className="space-y-2">
              <Field label="Start from" hint={bases.length ? <>Manage your resumes in <Link to="/documents#resumes" className="underline">My documents</Link>.</> : 'Your profile, or a resume you upload (PDF, Word, text or your own LaTeX).'}>
                <div className="flex flex-wrap gap-2">
                  <Select className="min-w-0 flex-1" value={baseId || 'profile'} onChange={(e) => setBaseId(e.target.value)} disabled={busy}>
                    <option value="profile">My profile</option>
                    {bases.map((r) => (
                      <option key={r.id} value={r.id}>{baseName(r)} · {typeLabel(r)}{r.is_primary ? ' · default' : ''}</option>
                    ))}
                  </Select>
                  {resumes.data && (
                    <Button asChild disabled={baseBusy === 'upload' || busy}>
                      <label className="cursor-pointer">
                        {baseBusy === 'upload' ? <Loader2 className="animate-spin" /> : <Upload />}
                        {baseBusy === 'upload' ? 'Uploading' : 'Upload'}
                        <input type="file" accept={BASE_ACCEPT} onChange={uploadNewBase} disabled={baseBusy === 'upload' || busy} className="sr-only" />
                      </label>
                    </Button>
                  )}
                </div>
              </Field>
              {baseBlocked && (
                <div className="rounded-sm border border-border bg-muted p-3 text-sm">
                  <p className="text-foreground" aria-live="polite">
                    {baseBusy === 'ai' ? `Reading ${baseName(chosen!)} into sections. This takes a few seconds.` : `To tailor ${baseName(chosen!)}, its sections need filling in once. Its file stays as it is.`}
                  </p>
                  {baseError?.id === chosen!.id && <p role="alert" className="mt-1 text-destructive">{baseError.message}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => prepareBase('profile')} disabled={baseBusy !== null}>
                      {baseBusy === 'profile' ? <Loader2 className="animate-spin" /> : <UserRound />}
                      Use my profile’s details
                    </Button>
                    <Button type="button" size="sm" onClick={() => prepareBase('ai')} disabled={baseBusy !== null}>
                      {baseBusy === 'ai' ? <Loader2 className="animate-spin" /> : <Sparkles />}
                      {baseBusy === 'ai' ? 'Reading' : `Read it with AI${BETA_FREE ? '' : ' (1 credit)'}`}
                    </Button>
                  </div>
                </div>
              )}
              {chosen && isTexBase(chosen) && (
                <p className="text-xs text-muted-foreground">Your LaTeX is tailored in place: the preamble, macros and layout stay yours; only bullet order and wording change.</p>
              )}
            </div>
          )}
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
          <DraftControls value={ui} onChange={setOptions} description={description} isResume={isResume} />
          {error && (
            <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {isResume && !missing.tailor && !needsResume && aiGate === 'ok' && (!chosen || baseReady(chosen)) && (
            <MatchEvidence job={{ title: jobTitle, company, description }} profile={profile} {...(chosen ? { resumeId: chosen.id } : { base: profileResume(profile) })} />
          )}
          <SampleResumeWarning />
          <div className="flex flex-wrap gap-2">
            {!(isResume && missing.tailor) && (needsResume ? <ResumeFirst why="Drafts are written from it." /> : <UpgradeGate feature="ai_drafts">{submit}</UpgradeGate>)}
            {isResume && (
              <Button type="button" onClick={fromProfile} disabled={busy} title="Your profile as a resume, without AI">
                <UserRound />
                From my profile
              </Button>
            )}
          </div>
        </form>

        <div ref={resultPanel} className={cn('flex min-h-[420px] min-w-0 scroll-mt-4 flex-col overflow-hidden rounded-md border border-border bg-card', folded && 'lg:min-h-0')}>
          {folded ? (
            <div className="flex items-center gap-2 border-b border-border py-2 pl-4 pr-2">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-medium text-foreground" title={jobTitle}>{prettyTitle(jobTitle) || 'Resume for this job'}</h2>
                <p className="flex min-w-0 gap-3 text-xs text-muted-foreground">
                  {company && <span className="truncate">{prettyCompany(company)}</span>}
                  {savedAt && <span className="shrink-0 max-sm:hidden">Saved {new Date(savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
                </p>
              </div>
              {!busy && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => { setFormOpen(true); setChatOpen(false); }} title="Change the job details or options and tailor again">
                    <Pencil />
                    <span className="max-md:hidden">Edit job</span>
                  </Button>
                  {canChat && !chatOpen && (
                    <Button size="sm" onClick={() => openChat(true)} aria-expanded={false} className="max-lg:hidden">
                      <Sparkles />
                      Ask AI to edit
                    </Button>
                  )}
                  {extension && !missing.render && (
                    <Button size="sm" onClick={useForUploads} disabled={rendering} title="The extension attaches this PDF when an application form asks for a resume" aria-label="Use this PDF for uploads in the extension">
                      <Upload />
                      <span className="max-sm:hidden">Use in extension</span>
                    </Button>
                  )}
                  {!missing.render && (
                    <Button size="sm" variant="primary" onClick={downloadPdf} disabled={rendering}>
                      {rendering ? <Loader2 className="animate-spin" /> : <Download />}
                      {rendering ? 'Making PDF' : <><span className="sm:hidden">PDF</span><span className="max-sm:hidden">Download PDF</span></>}
                    </Button>
                  )}
                  <MoreActions
                    items={[
                      ...(!missing.render ? [{ label: 'Download LaTeX (.tex)', icon: <FileCode />, onSelect: downloadTex }] : []),
                      ...(documents.data && !missing.render ? [{ label: keeping ? 'Saving to your account' : 'Save the PDF to my account', icon: <CloudUpload />, onSelect: keepInAccount, disabled: keeping || rendering }] : []),
                      ...(plainText ? [{ label: copied ? 'Copied' : 'Copy as text', icon: copied ? <Check /> : <Copy />, onSelect: copy }] : []),
                    ]}
                  />
                </div>
              )}
            </div>
          ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
            <h2 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-base font-semibold text-foreground">
              {kind === 'cold_email' || kind === 'referral' ? <Mail className="size-4 text-muted-foreground" /> : <FileText className="size-4 text-muted-foreground" />}
              {current.title}
              {savedAt && <span className="whitespace-nowrap text-xs font-normal text-muted-foreground">saved {new Date(savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
            </h2>
            {hasOutput && !busy && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {isResume ? (
                  <>
                    {canChat && (
                      <Button size="sm" onClick={() => openChat(!chatOpen)} aria-expanded={chatOpen} className={cn(chatOpen && 'bg-muted')}>
                        <Sparkles />
                        Ask AI to edit
                      </Button>
                    )}
                    {!missing.render && (
                      <Button size="sm" variant="primary" onClick={downloadPdf} disabled={rendering}>
                        {rendering ? <Loader2 className="animate-spin" /> : <Download />}
                        {rendering ? 'Making PDF' : 'PDF'}
                      </Button>
                    )}
                    {hasResult && !missing.render && (
                      <Button size="sm" onClick={downloadTex} title="The LaTeX source, to edit in Overleaf or the like">
                        <FileCode />
                        .tex
                      </Button>
                    )}
                    {documents.data && !missing.render && (
                      <Button size="sm" onClick={keepInAccount} disabled={keeping || rendering} title="Keep this PDF in your account, linked to this job and the resume it came from">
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
          )}
          {isResume && (missing.tailor || missing.render) && (
            <p className="border-b border-border bg-muted px-4 py-2.5 text-sm text-muted-foreground">
              {missing.tailor && missing.render
                ? 'AI tailoring and PDF download are coming soon. Until then, start from your profile, edit the wording here and copy the text.'
                : missing.tailor
                  ? 'AI tailoring is coming soon. Until then, start from your profile and edit the wording here.'
                  : 'PDF download is coming soon. Copy the text for now.'}
            </p>
          )}
          {isResume && hasResult && !busy && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2">
              <SegmentedControl
                size="sm"
                ariaLabel="Resume view"
                value={view}
                onChange={setView}
                options={[
                  { value: 'changes', label: 'What changed' },
                  { value: 'edit', label: 'Edit' },
                  { value: 'preview', label: 'Preview' },
                ]}
              />
              {resume && <TemplatePicker value={look.template} onChange={(t) => { setLook({ template: t }); setView('preview'); }} />}
              {resume && details.length > 0 && (
                <details className="relative text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Personal details ({look.details.filter((k) => details.some((d) => d.key === k)).length} shown)</summary>
                  <fieldset className="absolute left-0 top-full z-20 mt-1.5 w-72 space-y-1 rounded-md border border-border bg-popover p-3 shadow-lg">
                    <legend className="sr-only">Personal details to show</legend>
                    <p className="text-xs text-muted-foreground">Hidden unless you tick them. Common on Indian resumes; leave CTC off unless a recruiter asks.</p>
                    {details.map((d) => (
                      <label key={d.key} className="flex items-center gap-2">
                        <input type="checkbox" checked={look.details.includes(d.key)} onChange={(e) => setLook({ details: e.target.checked ? [...look.details, d.key] : look.details.filter((k) => k !== d.key) })} />
                        {d.line}
                      </label>
                    ))}
                  </fieldset>
                </details>
              )}
              {resume && (
                <div className="ml-auto">
                  <AtsCheckPanel resume={resume} jobDescription={description} company={company} jobTitle={jobTitle} />
                </div>
              )}
            </div>
          )}
          {busy ? (
            <div className="p-5">
              {isResume
                ? <AiWorking steps={stages.length ? stages : ['Reading the posting and your resume']} current={Math.max(0, stages.length - 1)} hint="usually 15-30 s" />
                : <AiWorking steps={['Reading the posting', 'Matching it to your experience', 'Writing']} hint="usually 8-15 s" />}
            </div>
          ) : isResume && hasResult ? (
            <div className={cn('flex-1 overflow-auto', view === 'preview' && !missing.render && previewUrl && 'bg-muted px-3 py-5 sm:px-8 sm:py-8')}>
              {view === 'changes' ? (
                <TailorChanges resume={rendered ?? undefined} edits={edits} changes={changes} rejected={rejected} notes={notes} warnings={warnings} />
              ) : view === 'edit' ? (
                resume ? (
                  <ResumeEditor key={resumeVersion} resume={resume} onChange={editResume} jobDescription={description} />
                ) : (
                  <Textarea aria-label="LaTeX source" value={tex ?? ''} onChange={(e) => editTex(e.target.value)} spellCheck={false} className="min-h-[480px] flex-1 rounded-none border-0 font-mono text-xs leading-relaxed focus:ring-0" />
                )
              ) : missing.render ? (
                rendered ? <ResumePreview resume={rendered} /> : <p className="p-6 text-sm text-muted-foreground">PDF preview is coming soon.</p>
              ) : !previewUrl && !previewError ? (
                <p className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground" aria-live="polite">
                  <Loader2 className="size-4 animate-spin" />
                  Typesetting the PDF
                </p>
              ) : previewError ? (
                <div className="space-y-2 p-4">
                  <div role="alert" className="space-y-3 rounded-sm border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                    <p>{previewError}</p>
                    {tex !== null && (
                      <div className="flex flex-wrap gap-2">
                        {canChat && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              openChat(true);
                              setQueuedChat({ id: queuedId.current++, text: `Fix this LaTeX compile error: ${previewError}` });
                            }}
                          >
                            <Sparkles />
                            Fix with AI
                          </Button>
                        )}
                        <Button size="sm" onClick={() => setView('edit')}>
                          <Pencil />
                          Edit LaTeX
                        </Button>
                      </div>
                    )}
                  </div>
                  {rendered && <ResumePreview resume={rendered} />}
                </div>
              ) : (
                <PdfPages url={previewUrl!} title="Resume preview" />
              )}
            </div>
          ) : isResume && legacyPdf ? (
            <p className="m-auto max-w-xs p-6 text-center text-sm text-muted-foreground">
              This is an older resume draft. Its PDF still downloads; tailor again to edit it here.
            </p>
          ) : output ? (
            <Textarea aria-label="Draft text" value={output} onChange={(e) => editOutput(e.target.value)} className="min-h-[380px] flex-1 rounded-none border-0 font-sans text-[15px] leading-relaxed focus:ring-0" />
          ) : (
            <p className="m-auto max-w-xs p-6 text-center text-sm text-muted-foreground">
              {isResume ? 'A copy of your resume with the most relevant experience first, in one of eight ATS-friendly templates or your own LaTeX. Every section stays.' : kind === 'cover_letter' ? 'A short, specific letter that names what in the posting matches your experience.' : kind === 'referral' ? 'A short message to someone at the company asking for a referral, in your voice.' : 'A four-line note to a recruiter or hiring manager.'}
            </p>
          )}
        </div>
        {canChat && !chatOpen && !busy && (
          <Button variant="primary" onClick={() => openChat(true)} className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-30 h-11 rounded-full px-4 shadow-lg lg:hidden">
            <Sparkles />
            Ask AI to edit
          </Button>
        )}
        {canChat && (
          <ResumeChat open={chatOpen} onClose={() => setChatOpen(false)} chat={chat!} draft={chatDraft!} profile={profile} onChange={applyChat} onRetailor={generate} retailorCost={weights.tailor} queuedMessage={queuedChat} />
        )}
      </div>
    </Page>
  );
}

type Action = { label: string; icon: React.ReactNode; onSelect: () => void; disabled?: boolean };
/** The draft's less frequent actions, behind one button: a menu that closes on pick, outside click or Escape. */
function MoreActions({ items }: { items: Action[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!items.length) return null;
  return (
    <div className="relative">
      <IconButton ref={anchor} label="More actions" size="sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><MoreHorizontal /></IconButton>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} className="w-64">
        <div role="menu" aria-label="More actions">
          {items.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              disabled={a.disabled}
              onClick={() => { setOpen(false); a.onSelect(); }}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm text-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:cursor-default disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-muted-foreground"
            >
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
      </Popover>
    </div>
  );
}
