import { lazy, Suspense, useState, useMemo, useEffect, useRef, type KeyboardEvent } from 'react';
import { track } from '../lib/track';

// react-markdown + rehype-raw/sanitize are ~150 kB: loaded when the first posting opens, not with the list.
const Markdown = lazy(() => import('./Markdown'));
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { ExternalLink, Copy, Check, Flag, Bug, EyeOff, ArrowLeft, FileText, Sparkles, PenLine, Mail, Puzzle } from 'lucide-react';
import type { Job, JobDetailResponse } from '../lib/api';
import { ApiError, fetcher } from '../lib/api';
import { CompanyLogo } from './CompanyLogo';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { Chip } from './ui/chip';
import { MapPin } from 'lucide-react';
import { FollowButton } from './FollowButton';
import { SaveButton } from './SaveButton';
import { ReportModal } from './ReportModal';
import { useToast } from './ui/toast';
import { Link } from 'react-router-dom';
import { formatFullDate, formatListDate, formatSalary, cn } from '../lib/utils';
/** Where shared job links point (the host that serves crawler job pages). */
const JOBS_HOST = String(SELFHOST ? window.location.origin : import.meta.env.VITE_JOBS_HOST || 'https://jobs.careeragent.fyi').replace(/\/+$/, '');
import { jobMeta, useDocumentMeta } from '../lib/docMeta';
import { allowJobPostingLd, applyTarget, freshness, hiddenReason, jobChips, locationSummary, requirementsLine, salaryLpa, sourceCredit } from '../lib/jobFacts';
import { useReportedJobs } from '../lib/useReportedJobs';
import { ScoreBadge } from './MatchEstimate';
import { hasSkill, scoreReason, type Estimate } from '../lib/matchEstimate';
import { Skeleton } from './ui/skeleton';
import { AiWorking } from './AiWorking';
import { saveEvaluations, score100, type JobEvaluation } from '../lib/evaluations';
import { getStoredProfile, useProfileReadyForAi, useStoredProfile } from '../lib/profileStorage';
import { BETA_FREE } from '../lib/beta';
import { aiError, evaluateJobs } from '../lib/saas/ai';
import { useAiGate } from '../lib/saas/flags';
import { useDrafts, draftKey } from '../lib/drafts';
import { primaryLocation } from './JobRow';
import { UpgradeGate } from './billing/UpgradeGate';
import { UpgradeDialog } from './billing/UpgradeDialog';
import { ResumeFirst } from './ResumeFirst';
import { SampleResumeWarning } from './SampleResumeWarning';
import { QuotaNotice } from './QuotaNotice';
import { useCreditWeights, useExtensionInstallUrl } from '../lib/saas/hooks';
import { credits as fmtCredits } from '../lib/saas/limits';
import { AppliedPrompt } from './AppliedPrompt';
import { noteApplyTap } from '../lib/applyFlow';
import { parseResumeDraft } from '../lib/tailoredResume';
import { socialProofLines, type JobStats } from '../lib/socialProof';
import { SimilarJobs } from './SimilarJobs';
import { useAuth } from '../context/AuthContext';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { isApplyExtensionNudgeSnoozed, shouldShowApplyExtensionNudge, snoozeApplyExtensionNudge } from '../lib/extensionInstall';
import { HOSTED, SELFHOST } from '../lib/mode';
import { FRONT_DOOR } from './SiteFooter';
import { useHiddenJobs } from '../lib/useHiddenJobs';

interface ReadingPaneProps {
  job: Job;
  /** Shown on phones, where the pane replaces the list. */
  onBack?: () => void;
}

/** Where else the posting is open: identical places once, the first six shown, the rest behind a toggle. */
function Locations({ members, total, onApply }: { members: { id: string; location?: string | null; url: string }[]; total: number; onApply: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const seen = new Set<string>();
  const rows = members.filter((m) => { const k = (m.location ?? '').trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  const shown = all ? rows : rows.slice(0, 6);
  // Postings of one place count once; only a group longer than the members the API lists keeps the API's count.
  total = Math.max(total - (members.length - rows.length), rows.length);
  return (
    <section aria-labelledby="locations-title" className="mb-8">
      <h3 id="locations-title" className="mb-3 flex items-center gap-1.5 text-sm font-medium text-foreground"><MapPin className="size-4" aria-hidden="true" />Open in {total} locations</h3>
      <ul className="grid gap-x-8 sm:grid-cols-2">
        {shown.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-3 border-b border-border py-3 text-sm">
            <span className="min-w-0 truncate">{m.location}</span>
            <a href={m.url} target="_blank" rel="noopener noreferrer" onClick={() => onApply(m.id)} aria-label={`Apply in ${m.location}`} className="inline-flex shrink-0 items-center gap-1 font-medium text-primary-text underline-offset-4 hover:underline">Apply<ExternalLink className="size-3" /></a>
          </li>
        ))}
      </ul>
      {rows.length > 6 && <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 text-sm font-medium text-primary-text underline-offset-4 hover:underline cursor-pointer">{all ? 'Show fewer locations' : `Show all ${rows.length} locations`}</button>}
    </section>
  );
}

export function ReadingPane({ job, onBack , evaluation, forYou, estimate, chosen = true }: ReadingPaneProps & { evaluation?: JobEvaluation; forYou?: boolean; estimate?: Estimate; /** false: the pane only previews the first listed job; the page keeps its own title */ chosen?: boolean }) {
  useEffect(() => {
    if (job?.id) {
      track('job_view', { job_id: job.id });
    }
  }, [job?.id]);
  const [showReportModal, setShowReportModal] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const aiGate = useAiGate('ai_evaluate');
  const evalCost = useCreditWeights().evaluate;
  // Signing in (or upgrading) comes first; the resume prompt is for someone who could run the evaluation now.
  const profileReady = useProfileReadyForAi();
  const profileUpdatedAt = useStoredProfile().updatedAt;
  const needsResume = !profileReady && aiGate === 'ok';
  const reason = scoreReason(evaluation?.reason, estimate);
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const { isReported, markReported } = useReportedJobs();
  const { hide: hideJob } = useHiddenJobs();
  const { session } = useAuth();
  const extensionInstalled = useExtensionStatus();
  const extensionInstallUrl = useExtensionInstallUrl();
  const [clickedJobId, setClickedJobId] = useState<string | null>(null);
  const [snoozed, setSnoozed] = useState(() => isApplyExtensionNudgeSnoozed());
  const applyRef = useRef<HTMLAnchorElement>(null);

  // The feed omits long fields; fetch the full posting when they are missing.
  const needsFullFetch = Boolean(job && !job.description && !job.cleaned_description && !job.raw_description);
  const { data: detailData, error: detailError, isLoading: isFetchingDetail } = useSWR<JobDetailResponse>(needsFullFetch && job?.id ? `/v1/jobs/${job.id}${forYou ? '?from=matches' : ''}` : null, fetcher);
  const detailQuota = detailError instanceof ApiError && detailError.daily;

  const current: Job = detailData?.job || job;
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const showExtensionNudge = shouldShowApplyExtensionNudge({
    clicked: clickedJobId === current.id,
    signedIn: Boolean(session),
    extensionInstalled,
    userAgent,
    snoozed,
  });

  const handleApplyClick = () => {
    noteApplyTap(current.id);
    setSnoozed(isApplyExtensionNudgeSnoozed());
    setClickedJobId(current.id);
  };

  const handleSnoozeExtensionNudge = () => {
    snoozeApplyExtensionNudge();
    setSnoozed(true);
    setClickedJobId(null);
    applyRef.current?.focus();
  };

  const handleNudgeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      setClickedJobId(null);
      applyRef.current?.focus();
    }
  };
  // Aggregate view/apply counts (the API hides any under 5). Optional: no polling, a 404 or any error just shows nothing.
  const { data: stats } = useSWR<JobStats>(current.id ? `/v1/jobs/${current.id}/stats` : null,
     fetcher, { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false });
  const proof = socialProofLines(stats);
  const drafts = useDrafts();
  const resumeDraft = drafts[draftKey('resume', current.id, current.company, current.title)];
  const hasResume = Boolean(resumeDraft);
  // A JSON or LaTeX resume renders to a PDF whenever it is opened; an older draft has only the PDF it was typeset to.
  const resumeReady = Boolean(resumeDraft && (resumeDraft.pdf || parseResumeDraft(resumeDraft.text) || /\\begin\s*\{document\}/.test(resumeDraft.text)));
  const hasLetter = Boolean(drafts[draftKey('cover_letter', current.id, current.company, current.title)]);
  const hasReferral = Boolean(drafts[draftKey('referral', current.id, current.company, current.title)]);
  const meta = current.structured_metadata;
  const seo = jobMeta(current);
  useDocumentMeta(chosen ? seo.title : null, chosen ? seo.description : null);
  const destinationUrl = applyTarget(current);
  const credit = sourceCredit(current);
  const fresh = freshness(current);
  const chips = jobChips(current);
  const hidden = hiddenReason(current);
  const summary = requirementsLine(current);
  const places = locationSummary(current);
  const members = (current.group ?? []).filter((m) => m.location);
  const reported = isReported(current.id);
  const location = places ?? primaryLocation(current);
  const workplace = (current.workplace_type || meta?.remote_policy || '').toLowerCase();
  const posted = current.posted_at || current.created_at;
  
  // Past the daily quota the full posting does not load; the feed's excerpt, when it sent one, stands in.
  const rawDesc = current.description || current.cleaned_description || current.raw_description || (detailQuota && current.excerpt) || '';
  const description = useMemo(() => {
    if (typeof document === 'undefined') return rawDesc;
    const txt = document.createElement('textarea');
    txt.innerHTML = rawDesc;
    return txt.value;
  }, [rawDesc]);
  


  const salary = formatSalary(meta?.salary_min, meta?.salary_max, meta?.currency, current.country_code);

  // Workplace, type, pay, sponsorship, clearance and source are chips beside the experience chips, not a block of their own.
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  const metaChips = [
    workplace && cap(workplace),
    current.employment_type && current.employment_type.replace('_', '-').replace(/^\w/, (c) => c.toUpperCase()),
    salary && !salaryLpa(current) && salary,
    meta?.visa_sponsorship === true && 'Sponsorship offered',
    meta?.visa_sponsorship === false && 'No sponsorship',
    meta?.clearance_required && 'Clearance required',
    current.ats_provider && current.ats_provider.toLowerCase() !== 'custom' && `via ${cap(current.ats_provider)}`,
  ].filter(Boolean) as string[];

  const handleCopyLink = async () => {
    const cleanUrl = `${JOBS_HOST}/j/${encodeURIComponent(current.id)}`;
    // Phones and other devices with a share sheet get it; cancelling it is not an error. Anything else copies.
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: `${current.title} at ${current.company}`, url: cleanUrl });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setCopied(true);
      toast('Link copied', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy the link', 'error');
    }
  };



  /** Score this one posting (costs the evaluate weight in credits). */
  const evaluateOne = async () => {
    setEvaluating(true);
    const job = { id: current.id, title: current.title, company: current.company, location: location || undefined, description: description.slice(0, 4000) };
    try {
      const { results } = await evaluateJobs([job], getStoredProfile());
      if (results.length === 0) toast('The AI could not score this posting. Try again.', 'error');
      else saveEvaluations(results);
    } catch (e) {
      const { message, upgrade } = aiError(e);
      if (upgrade) setUpgradeOpen(true);
      else toast(message, 'error');
    } finally {
      setEvaluating(false);
    }
  };

  // Google for Jobs structured data
  const jobSchema = useMemo(() => {
    // Himalayas and Remotive terms forbid passing their postings to Google Jobs.
    if (!allowJobPostingLd(current)) return null;
    const isRemote = workplace === 'remote';
    const schema: Record<string, unknown> = {
      '@context': 'https://schema.org/',
      '@type': 'JobPosting',
      title: current.title,
      description: description || current.title,
      datePosted: posted ? new Date(posted).toISOString() : new Date().toISOString(),
      hiringOrganization: { '@type': 'Organization', name: current.company },
      directApply: true,
      url: destinationUrl,
    };
    if (current.employment_type) schema.employmentType = current.employment_type.toUpperCase().replace('-', '_');
    if (isRemote) {
      schema.jobLocationType = 'TELECOMMUTE';
      if (current.country_code) schema.applicantLocationRequirements = { '@type': 'Country', name: current.country_code };
    } else if (location) {
      schema.jobLocation = {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: location, ...(current.country_code ? { addressCountry: current.country_code } : {}) },
      };
    }
    if (meta?.salary_min || meta?.salary_max) {
      schema.baseSalary = {
        '@type': 'MonetaryAmount',
        currency: meta.currency || (current.country_code === 'IN' ? 'INR' : 'USD'),
        value: { '@type': 'QuantitativeValue', ...(meta.salary_min ? { minValue: meta.salary_min } : {}), ...(meta.salary_max ? { maxValue: meta.salary_max } : {}), unitText: 'YEAR' },
      };
    }
    return schema;
  }, [current, meta, destinationUrl, description, location, posted, workplace]);

  const openDrafts = (kind: 'resume' | 'cover_letter' | 'referral') => {
    try {
      sessionStorage.setItem('careeragent_draft_context', JSON.stringify({ jobId: current.id, company: current.company, title: current.title, description: description.slice(0, 12_000) }));
    } catch {}
    navigate(`/drafts?kind=${kind}&job=${encodeURIComponent(current.id)}`);
  };

  return (
    <>
      {jobSchema && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jobSchema).replace(/</g, '\\u003c') }} />}
      <article className="flex h-full min-h-0 flex-col bg-card lg:rounded-md lg:border lg:border-border">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            {onBack && (
              <Button variant="ghost" size="sm" onClick={onBack} className="lg:hidden -ml-2 min-h-[44px] px-3">
                <ArrowLeft />
                Jobs
              </Button>
            )}
            <span className="truncate" title={formatFullDate(posted)}>
              {fresh.posted ?? 'Posted recently'}
            </span>
            {fresh.checked && <span className="hidden shrink-0 text-success sm:inline">· {fresh.checked}</span>}
          </div>
          <div className="flex items-center gap-0.5">
            <IconButton label={copied ? 'Link copied' : 'Copy link to this job'} size="sm" onClick={handleCopyLink}>
              {copied ? <Check className="text-success" /> : <Copy />}
            </IconButton>
            {HOSTED ? (
              <>
                <IconButton label="Report a problem with the site" size="sm" onClick={() => navigate(`/report?from=${encodeURIComponent(window.location.href)}`)}>
                  <Bug />
                </IconButton>
                <IconButton label={reported ? 'You reported this posting' : 'Report this posting'} size="sm" tone="danger" disabled={reported} onClick={() => setShowReportModal(true)}>
                  <Flag className={reported ? 'fill-current text-success' : ''} />
                </IconButton>
              </>
            ) : (
              <>
                <IconButton label="Hide this job" size="sm" onClick={() => { hideJob(current.id); onBack?.(); }}>
                  <EyeOff />
                </IconButton>
                <IconButton label="Report an issue" size="sm" onClick={() => window.open(`${FRONT_DOOR}/issues`, '_blank', 'noopener,noreferrer')}>
                  <Bug />
                </IconButton>
              </>
            )}
          </div>
        </div>

        {/* The pane flexes with the screen; the posting keeps one 820px column (the description stops at 72ch, see .reading), with the AI column beside it at 2xl. */}
        <div key={current.id} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-8 sm:px-8 [&>*]:max-w-[820px] 2xl:grid 2xl:grid-cols-[minmax(0,820px)_360px] 2xl:[grid-template-rows:auto_auto_auto_auto_1fr] 2xl:content-start 2xl:justify-center 2xl:gap-x-10">
          <header className="flex items-start gap-4">
            <CompanyLogo name={current.company} className="size-12 shrink-0 rounded-md border border-border" />
            <div className="min-w-0 flex-1">
              <h1 className="text-[19px] font-medium leading-snug tracking-tight text-foreground">{current.title}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
                <Link
                  to={`/companies/${current.company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`}
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                  title={`About ${current.company}`}
                >
                  {current.company}
                </Link>
                {location && <span>· {location}</span>}
                {current.country_code && (!location || !location.toUpperCase().includes(current.country_code.toUpperCase())) && (
                  <span>· {current.country_code}</span>
                )}
              </p>
              {credit && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {credit.href ? <a href={credit.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">{credit.text}</a> : credit.text}
                </p>
              )}
              {(chips.length > 0 || metaChips.length > 0) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {chips.map((c) => <Chip key={c.key} size="sm" tone={c.tone}>{c.label}</Chip>)}
                  {metaChips.map((m) => <Chip key={m} size="sm" tone="neutral">{m}</Chip>)}
                </div>
              )}
              {proof.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{proof.join(' · ')}</p>}
              {summary && <p className="mt-3 text-sm text-foreground">{summary}</p>}
              {hidden && <p className="mt-2 rounded-xs border border-border bg-muted px-3 py-2 text-sm text-muted-foreground" role="note">{hidden}</p>}
            </div>
          </header>

          {/* One grid child with the answers below it, so the 2xl rows (header, actions, facts...) stay as they were. */}
          <div>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Button asChild variant="primary" size="lg" className="max-w-full">
              <a ref={applyRef} href={destinationUrl} target="_blank" rel="noopener noreferrer" onClick={handleApplyClick}>
                <span>Apply</span>
                <ExternalLink />
              </a>
            </Button>
            <SaveButton job={current} variant="labelled" />
            <FollowButton company={current.company} size="lg" />
          </div>
          {showExtensionNudge && (
            <div
              role="region"
              aria-label="Chrome extension autofill"
              aria-live="polite"
              onKeyDown={handleNudgeKeyDown}
              className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-md border border-border bg-muted/50 px-4 py-3 text-sm"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Puzzle className="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden="true" />
                <p className="min-w-0 text-foreground">
                  Applying? The CareerAgent extension fills this form for you.{' '}
                  <span className="text-muted-foreground">It never submits.</span>
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button asChild variant="secondary" size="sm">
                  <a href={extensionInstallUrl} target="_blank" rel="noopener noreferrer">
                    <span>Install extension</span>
                    <ExternalLink aria-hidden="true" />
                  </a>
                </Button>
                <Button variant="ghost" size="sm" onClick={handleSnoozeExtensionNudge}>
                  Not now
                </Button>
              </div>
            </div>
          )}
          </div>

          {/* At 2xl the AI box and the evaluation sit in a sticky right column beside the posting; below that, in the flow. */}
          <div className="2xl:col-start-2 2xl:row-start-1 2xl:row-span-5 2xl:sticky 2xl:top-0 2xl:self-start 2xl:[&>*:first-child]:mt-0">
          <section aria-labelledby="draft-title" className="mt-8 rounded-md border border-border bg-muted/50 p-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-foreground" />
                <h3 id="draft-title" className="text-sm font-medium text-foreground">Draft with AI</h3>
                <span className="hidden sm:inline text-xs text-muted-foreground">Uses your profile and this posting</span>
              </div>
            </div>
            {!evaluation && needsResume && (
              <ResumeFirst className="mt-4 flex-col items-start gap-3 rounded-md border border-border bg-card p-4" />
            )}
            {!evaluation && !needsResume && <SampleResumeWarning className="mt-4" />}
            {!evaluation && !needsResume && (
              <div className="mt-4 rounded-md border border-border bg-card p-5">
                {evaluating ? <AiWorking steps={['Reading the posting', 'Comparing it with your resume', 'Scoring the fit']} hint="usually 5-15 s" /> : (
                  <>
                    <p className="text-sm font-medium text-foreground">How well do you fit this job?</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">AI compares the posting with your profile and gives a score out of 100.</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <UpgradeGate feature="ai_evaluate">
                        <Button onClick={evaluateOne} disabled={!description} variant="primary">
                          <Sparkles className="size-4" />Evaluate with AI
                        </Button>
                      </UpgradeGate>
                      <span className="text-xs text-muted-foreground">
                        {!description ? 'No description to read' : aiGate === 'ok' && !BETA_FREE ? `${fmtCredits(evalCost)} AI credit${evalCost === 1 ? '' : 's'}` : 'Scores this posting against your profile'}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="mt-4 grid gap-3 sm:grid-cols-2 2xl:grid-cols-1">
              <button
                type="button"
                onClick={() => openDrafts('resume')}
                className="group flex items-start gap-3 rounded-xs border border-border bg-card p-4 text-left transition-colors hover:border-border-strong cursor-pointer"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xs bg-muted text-foreground [&_svg]:size-4">
                  <FileText />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">Tailored resume{hasResume && (resumeReady ? <span className="ml-2 rounded-full bg-tint-green px-2 py-0.5 text-xs font-medium">Ready</span> : <span className="ml-2 rounded-full bg-tint-yellow px-2 py-0.5 text-xs font-medium" title="The LaTeX is saved but no PDF was typeset. Open it to fix and recompile.">No PDF yet</span>)}</span>
                  <span className="block text-xs text-muted-foreground">{hasResume ? 'Open the PDF you made for this posting.' : 'Reorders and rewords your bullets for this role.'}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => openDrafts('cover_letter')}
                className="group flex items-start gap-3 rounded-xs border border-border bg-card p-4 text-left transition-colors hover:border-border-strong cursor-pointer"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xs bg-muted text-foreground [&_svg]:size-4">
                  <PenLine />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">Cover letter{hasLetter && <span className="ml-2 rounded-full bg-tint-green px-2 py-0.5 text-xs font-medium">Ready</span>}</span>
                  <span className="block text-xs text-muted-foreground">{hasLetter ? 'Open the letter you made for this posting.' : 'Three short paragraphs in your voice, ready to edit.'}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => openDrafts('referral')}
                className="group flex items-start gap-3 rounded-xs border border-border bg-card p-4 text-left transition-colors hover:border-border-strong cursor-pointer"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xs bg-muted text-foreground [&_svg]:size-4">
                  <Mail />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">Draft referral{hasReferral && <span className="ml-2 rounded-full bg-tint-green px-2 py-0.5 text-xs font-medium">Ready</span>}</span>
                  <span className="block text-xs text-muted-foreground">{hasReferral ? 'Open the message you made for this posting.' : 'A short, low-pressure ask to someone at the company.'}</span>
                </span>
              </button>
            </div>
            {current.company && (
              <a
                href={`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(current.company)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                <img src="/logos/linkedin.svg" alt="" className="size-3.5" />
                Find people at {current.company} and ask for a referral
              </a>
            )}
          </section>
          {profileReady && (evaluation || estimate) && (() => {
            const bring = evaluation ? evaluation.matches : estimate?.skills_have ?? [];
            const want = evaluation ? evaluation.gaps : estimate?.skills_missing ?? [];
            const pct = evaluation ? score100(evaluation) : Math.max(0, Math.min(100, Math.round(estimate?.match ?? 0)));
            return (
              <section aria-label={evaluation ? 'AI evaluation' : 'Estimated match'} className="mt-8 rounded-md border border-border bg-muted/50 p-5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <ScoreBadge evaluation={evaluation} estimate={estimate} />
                  <span className="text-xs text-muted-foreground">
                    {evaluation ? `AI reviewed, read against the full description and your resume · ${formatListDate(evaluation.evaluatedAt)}` : 'Estimated from skills, target roles and experience, not read by AI'}
                  </span>
                </div>
                <div role="meter" aria-label={`${pct} out of 100`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="mt-3 h-1 overflow-hidden rounded-full bg-muted-foreground/20">
                  <div className="h-full rounded-full bg-foreground/70" style={{ width: `${pct}%` }} />
                </div>
                {reason && evaluation && <p className="mt-3 text-sm text-foreground">{evaluation.reason}</p>}
                {evaluation && profileUpdatedAt && Date.parse(profileUpdatedAt) > Date.parse(evaluation.evaluatedAt) && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>Your profile changed after this score.</span>
                    <Button onClick={evaluateOne} disabled={!description} loading={evaluating} variant="secondary">
                      {evaluating ? 'Scoring…' : 'Re-evaluate'}
                    </Button>
                  </div>
                )}
                {(bring.length > 0 || want.length > 0) && (
                  <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm">
                    {bring.length > 0 && <div><dt className="text-xs text-muted-foreground">You bring</dt><dd className="text-foreground">{bring.join(' · ')}</dd></div>}
                    {want.length > 0 && <div><dt className="text-xs text-muted-foreground">They also want</dt><dd className="text-foreground">{want.join(' · ')}</dd></div>}
                  </dl>
                )}
                {!evaluation && <p className="mt-3 text-xs text-muted-foreground">Run an AI evaluation for a full read.</p>}
              </section>
            );
          })()}
          </div>





          {(meta?.tech_stack?.length || meta?.required_skills?.length) ? (
            <div className="mt-8 space-y-6">
              {meta?.tech_stack && meta.tech_stack.length > 0 && (
                <div>
                  <h3 className="mb-2.5 text-xs text-muted-foreground">Stack</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {meta.tech_stack.map((item) => (
                      <Chip key={item} size="sm" tone={hasSkill(estimate?.skills_have, item) ? 'good' : 'neutral'}>{hasSkill(estimate?.skills_have, item) && <Check aria-label="You have this" />}{item}</Chip>
                    ))}
                  </div>
                </div>
              )}
              {meta?.required_skills && meta.required_skills.length > 0 && (
                <div>
                  <h3 className="mb-2.5 text-xs text-muted-foreground">Skills they ask for</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {meta.required_skills.map((s) => (
                      <Chip key={s} size="sm" tone={hasSkill(estimate?.skills_have, s) ? 'good' : 'neutral'}>{hasSkill(estimate?.skills_have, s) && <Check aria-label="You have this" />}{s}</Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          <div className="mt-8">
            {members.length > 1 && (
              <Locations members={members} total={Math.max(current.group_places ?? current.group_size ?? 0, members.length)} onApply={noteApplyTap} />
            )}
            {isFetchingDetail ? (
              <div className="space-y-3" aria-busy="true" aria-label="Loading description">
                <div className="h-4 w-1/3 animate-pulse rounded-sm bg-muted" />
                <div className="h-3.5 w-full animate-pulse rounded-sm bg-muted" />
                <div className="h-3.5 w-11/12 animate-pulse rounded-sm bg-muted" />
                <div className="h-3.5 w-4/5 animate-pulse rounded-sm bg-muted" />
              </div>
            ) : description || detailQuota ? (
              <>
                {description && (
                  <div className="reading">
                    <Suspense fallback={<Skeleton className="h-40 w-full" />}><Markdown>{description}</Markdown></Suspense>
                  </div>
                )}
                {detailQuota && <QuotaNotice className={cn('max-w-md rounded-md border border-border-strong', description && 'mt-6')} />}
              </>
            ) : (
              <p className="text-base text-muted-foreground">
                No description from the employer. Read the posting on {credit ? credit.text.replace('via ', '') : `${current.company}'s site`}.
              </p>
            )}
            <SimilarJobs jobId={current.id} />
          </div>
        </div>
      </article>

      <AppliedPrompt key={current.id} job={current} />
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <ReportModal jobId={current.id} jobTitle={current.title} isOpen={showReportModal} onClose={() => setShowReportModal(false)} onReportSuccess={() => markReported(current.id)} />
    </>
  );
}
