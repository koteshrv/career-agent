import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { ExternalLink, Copy, Check, Flag, ArrowLeft, FileText, Sparkles, PenLine, Star } from 'lucide-react';
import type { Job, JobDetailResponse } from '../lib/api';
import { ApiError, fetcher } from '../lib/api';
import { CompanyLogo } from './CompanyLogo';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { Chip } from './ui/chip';
import { MapPin } from 'lucide-react';
import { ReportModal } from './ReportModal';
import { useToast } from './ui/toast';
import { Link } from 'react-router-dom';
import { formatFullDate, formatSalary, cn } from '../lib/utils';
import { jobMeta, useDocumentMeta } from '../lib/docMeta';
import { allowJobPostingLd, applyTarget, freshness, hiddenReason, jobChips, locationSummary, requirementsLine, salaryLpa, sourceCredit } from '../lib/jobFacts';
import { useReportedJobs } from '../lib/useReportedJobs';
import { ScoreBadge } from './MatchEstimate';
import { haveLine, missingLine, hasSkill, type Estimate } from '../lib/matchEstimate';
import { VERDICT_LABEL, saveEvaluations, score100, type JobEvaluation } from '../lib/evaluations';
import { getStoredProfile, useProfileReadyForAi } from '../lib/profileStorage';
import { BETA_FREE } from '../lib/beta';
import { aiError, evaluateJobs } from '../lib/saas/ai';
import { useAiGate } from '../lib/saas/flags';
import { usePins, togglePin } from '../lib/foryou';
import { useDrafts, draftKey } from '../lib/drafts';
import { primaryLocation } from './JobRow';
import { UpgradeGate } from './billing/UpgradeGate';
import { UpgradeDialog } from './billing/UpgradeDialog';
import { AppliedButton } from './AppliedButton';
import { ResumeFirst } from './ResumeFirst';
import { QuotaNotice } from './QuotaNotice';
import { AppliedPrompt } from './AppliedPrompt';
import { noteApplyTap } from '../lib/applyFlow';
import { parseResumeDraft } from '../lib/tailoredResume';
import { useSignedInAction } from './auth/RequireAccount';

interface ReadingPaneProps {
  job: Job;
  /** Shown on phones, where the pane replaces the list. */
  onBack?: () => void;
}

export function ReadingPane({ job, onBack , evaluation, forYou, estimate }: ReadingPaneProps & { evaluation?: JobEvaluation; forYou?: boolean; estimate?: Estimate }) {
  const [showReportModal, setShowReportModal] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const aiGate = useAiGate('ai_evaluate');
  // Signing in (or upgrading) comes first; the resume prompt is for someone who could run the evaluation now.
  const needsResume = !useProfileReadyForAi() && aiGate === 'ok';
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const { isReported, markReported } = useReportedJobs();

  // The feed omits long fields; fetch the full posting when they are missing.
  const needsFullFetch = Boolean(job && !job.description && !job.cleaned_description && !job.raw_description);
  const { data: detailData, error: detailError, isLoading: isFetchingDetail } = useSWR<JobDetailResponse>(needsFullFetch && job?.id ? `/v1/jobs/${job.id}${forYou ? '?from=matches' : ''}` : null, fetcher);
  const detailQuota = detailError instanceof ApiError && detailError.daily;

  const current: Job = detailData?.job || job;
  const pins = usePins();
  const pinned = pins.includes(current.id);
  const drafts = useDrafts();
  const resumeDraft = drafts[draftKey('resume', current.id, current.company, current.title)];
  const hasResume = Boolean(resumeDraft);
  // A JSON resume renders to a PDF whenever it is opened; an older LaTeX draft has only the PDF it was typeset to.
  const resumeReady = Boolean(resumeDraft && (resumeDraft.pdf || parseResumeDraft(resumeDraft.text)));
  const signedIn = useSignedInAction();
  const hasLetter = Boolean(drafts[draftKey('cover_letter', current.id, current.company, current.title)]);
  const meta = current.structured_metadata;
  const seo = jobMeta(current);
  useDocumentMeta(seo.title, seo.description);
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
  
  const decodeHtml = (html: string) => {
    if (typeof document === 'undefined') return html;
    const txt = document.createElement('textarea');
    txt.innerHTML = html;
    return txt.value;
  };

  // Past the daily quota the full posting does not load; the feed's excerpt, when it sent one, stands in.
  const rawDesc = current.description || current.cleaned_description || current.raw_description || (detailQuota && current.excerpt) || '';
  const description = decodeHtml(rawDesc);
  


  const salary = formatSalary(meta?.salary_min, meta?.salary_max, meta?.currency, current.country_code);

  const facts: Array<[string, string]> = [];
  if (workplace) facts.push(['Workplace', workplace.charAt(0).toUpperCase() + workplace.slice(1)]);
  if (current.employment_type) facts.push(['Type', current.employment_type.replace('_', '-').replace(/^\w/, (c) => c.toUpperCase())]);
  if (salary && !salaryLpa(current)) facts.push(['Compensation', salary]);
  if (meta?.visa_sponsorship !== null && meta?.visa_sponsorship !== undefined) facts.push(['Sponsorship', meta.visa_sponsorship ? 'Offered' : 'Not offered']);
  if (meta?.clearance_required) facts.push(['Clearance', 'Required']);
  if (current.ats_provider && current.ats_provider.toLowerCase() !== 'custom') facts.push(['Source', current.ats_provider.charAt(0).toUpperCase() + current.ats_provider.slice(1)]);

  const handleCopyLink = async () => {
    const cleanUrl = `${window.location.origin}/jobs/${encodeURIComponent(current.id)}`;
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setCopied(true);
      toast('Link copied', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy the link', 'error');
    }
  };



  /** Score this one posting (1 AI credit). */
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

  const openDrafts = (kind: 'resume' | 'cover_letter') => {
    try {
      sessionStorage.setItem('careeragent_draft_context', JSON.stringify({ jobId: current.id, company: current.company, title: current.title, description: description.slice(0, 12_000) }));
    } catch {}
    navigate(`/drafts?kind=${kind}`);
  };

  return (
    <>
      {jobSchema && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jobSchema).replace(/</g, '\\u003c') }} />}
      <article className="flex h-full min-h-0 flex-col bg-card lg:rounded-md lg:border lg:border-border">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            {onBack && (
              <Button variant="ghost" size="sm" onClick={onBack} className="lg:hidden -ml-2">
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
            <IconButton label={reported ? 'You reported this posting' : 'Report this posting'} size="sm" tone="danger" disabled={reported} onClick={() => setShowReportModal(true)}>
              <Flag className={reported ? 'fill-current text-success' : ''} />
            </IconButton>
            {import.meta.env.VITE_APP_MODE !== 'selfhosted' && (
              <Link to={`/report?kind=job&job=${encodeURIComponent(current.id)}&from=${encodeURIComponent(window.location.href)}`} className="ml-1 hidden text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground sm:inline">
                Report a problem
              </Link>
            )}
          </div>
        </div>

        {/* The pane flexes with the screen; the posting keeps one 820px column (the description stops at 72ch, see .reading), with the AI column beside it at 2xl. */}
        <div key={current.id} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6 [&>*]:max-w-[820px] 2xl:grid 2xl:grid-cols-[minmax(0,820px)_360px] 2xl:[grid-template-rows:auto_auto_auto_auto_1fr] 2xl:content-start 2xl:justify-center 2xl:gap-x-10">
          <header className="flex items-start gap-3.5">
            <CompanyLogo name={current.company} className="size-12 shrink-0 rounded-md border border-border" />
            <div className="min-w-0 flex-1">
              <h2 className="text-[19px] font-medium leading-snug tracking-tight text-foreground">{current.title}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{current.company}</span>
                {location && <> · {location}</>}
                {current.country_code && <> · {current.country_code}</>}
              </p>
              {credit && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {credit.href ? <a href={credit.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">{credit.text}</a> : credit.text}
                </p>
              )}
              {chips.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {chips.map((c) => <Chip key={c.key} size="sm" tone={c.tone}>{c.label}</Chip>)}
                </div>
              )}
              {summary && <p className="mt-2 text-sm text-foreground">{summary}</p>}
              {hidden && <p className="mt-2 rounded-xs border border-border bg-muted px-3 py-2 text-sm text-muted-foreground" role="note">{hidden}</p>}
            </div>
          </header>

          {/* One grid child with the answers below it, so the 2xl rows (header, actions, facts...) stay as they were. */}
          <div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button asChild variant="primary" size="lg" className="max-w-full">
              <a href={destinationUrl} target="_blank" rel="noopener noreferrer" onClick={() => noteApplyTap(current.id)}>
                <span className="truncate">Apply on {credit ? credit.text.replace('via ', '') : `${current.company}'s site`}</span>
                <ExternalLink />
              </a>
            </Button>

            <AppliedButton job={current} />

            {(!forYou || pinned) && (
            <Button
              variant="secondary"
              size="lg"
              aria-pressed={pinned}
              className={pinned ? 'border-transparent bg-tint-yellow' : ''}
              onClick={() => signedIn(() => {
                const now = togglePin(current.id);
                toast(now ? 'Added to For you' : 'Removed from For you', 'success');
              })}
              title={pinned ? 'Remove from For you' : 'Keep this posting on For you and include it when you evaluate'}
            >
              <Star className={pinned ? 'fill-current' : ''} />
              {pinned ? (forYou ? 'Remove from For you' : 'In For you') : 'Add to For you'}
            </Button>
            )}
          </div>
          </div>
          {/* At 2xl the AI box and the evaluation sit in a sticky right column beside the posting; below that, in the flow. */}
          <div className="2xl:col-start-2 2xl:row-start-1 2xl:row-span-5 2xl:sticky 2xl:top-0 2xl:self-start 2xl:[&>*:first-child]:mt-0">
          <section aria-labelledby="draft-title" className="mt-5 rounded-md border border-border bg-muted/50 p-3.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-foreground" />
                <h3 id="draft-title" className="text-sm font-medium text-foreground">Draft with AI</h3>
                <span className="hidden sm:inline text-xs text-muted-foreground">Uses your profile and this posting</span>
              </div>
            </div>
            {!evaluation && (
              <div className="mt-3 relative overflow-hidden rounded-md border border-border bg-card">
                 {/* Blurred dummy evaluation */}
                 <div aria-hidden="true" className="p-3.5 opacity-30 blur-[4px] select-none pointer-events-none grayscale-[0.8] bg-tint-green/30">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-medium tabular-nums text-foreground">90<span className="text-sm text-muted-foreground">/100</span></span>
                      <span className="text-sm font-medium text-foreground">Apply</span>
                      <span className="text-xs text-muted-foreground">AI triage against your profile</span>
                    </div>
                    <p className="mt-1.5 text-sm text-foreground">Strong match. You have the exact 3+ years of experience and distributed systems knowledge required.</p>
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs text-muted-foreground">You bring</dt>
                        <dd className="text-foreground">Required skills · Domain experience</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">They also want</dt>
                        <dd className="text-foreground">Specific tool knowledge</dd>
                      </div>
                    </dl>
                 </div>
                 
                 {/* Overlay CTA */}
                 <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background/20 backdrop-blur-[1px] text-center p-4">
                   {needsResume ? (
                     <ResumeFirst className="flex-col rounded-md border border-border bg-background/90 p-3 shadow-sm" />
                   ) : (<>
                   <UpgradeGate feature="ai_evaluate" className="shadow-lg mb-2">
                     <Button onClick={evaluateOne} disabled={evaluating || !description} variant="primary" className="shadow-lg mb-2">
                       <Sparkles className={cn('size-4', evaluating && 'animate-pulse')} />
                       {evaluating ? 'Scoring this posting' : 'Evaluate with AI'}
                     </Button>
                   </UpgradeGate>
                   <span className="text-[11px] font-medium text-foreground bg-background/90 px-2 py-0.5 rounded-sm border border-border shadow-sm mb-2">
                     {!description ? 'No description to read' : aiGate === 'ok' && !BETA_FREE ? '1 AI credit' : 'Scores this posting against your profile'}
                   </span>
                   <p className="text-[11px] text-muted-foreground max-w-[200px] leading-tight">
                     For batch evaluation, go to <Link to="/matches" className="text-primary hover:underline font-medium">For you</Link>.
                   </p>
                   </>)}
                 </div>
              </div>
            )}
            <div className="mt-3 grid gap-2 sm:grid-cols-2 2xl:grid-cols-1">
              <button
                type="button"
                onClick={() => openDrafts('resume')}
                className="group flex items-start gap-3 rounded-xs border border-border bg-card p-3 text-left transition-colors hover:border-border-strong cursor-pointer"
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
                className="group flex items-start gap-3 rounded-xs border border-border bg-card p-3 text-left transition-colors hover:border-border-strong cursor-pointer"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xs bg-muted text-foreground [&_svg]:size-4">
                  <PenLine />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">Cover letter{hasLetter && <span className="ml-2 rounded-full bg-tint-green px-2 py-0.5 text-xs font-medium">Ready</span>}</span>
                  <span className="block text-xs text-muted-foreground">{hasLetter ? 'Open the letter you made for this posting.' : 'Three short paragraphs in your voice, ready to edit.'}</span>
                </span>
              </button>
            </div>
          </section>
          {!evaluation && estimate && typeof estimate.match === 'number' && (
            <section aria-label="Match estimate" className="mt-5 rounded-md border border-border bg-muted/50 p-3.5">
              <p className="flex text-sm"><ScoreBadge estimate={estimate} /></p>
              {haveLine(estimate.skills_have) && <p className="mt-2 text-sm text-foreground">{haveLine(estimate.skills_have)}</p>}
              {missingLine(estimate.skills_missing) && <p className="mt-1 text-sm text-foreground">{missingLine(estimate.skills_missing)}</p>}
              <p className="mt-2 text-xs text-muted-foreground">Estimate from your skills, target roles and experience. Run an AI evaluation for a full read.</p>
            </section>
          )}
          {evaluation && (
            <section aria-label="AI evaluation" className={cn('mt-5 rounded-md border border-border p-3.5', evaluation.verdict === 'PASS' ? 'bg-tint-green/60' : evaluation.verdict === 'MARGINAL' ? 'bg-tint-yellow/60' : 'bg-muted')}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-lg font-medium tabular-nums text-foreground">{score100(evaluation)}<span className="text-sm text-muted-foreground">/100</span></span>
                <span className="text-sm font-medium text-foreground">{VERDICT_LABEL[evaluation.verdict]}</span>
                <span className="text-xs text-muted-foreground">AI triage against your profile · {new Date(evaluation.evaluatedAt).toLocaleDateString()}</span>
              </div>
              <p className="mt-1.5 text-sm text-foreground">{evaluation.reason}</p>
              {(evaluation.matches.length > 0 || evaluation.gaps.length > 0) && (
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 2xl:grid-cols-1">
                  {evaluation.matches.length > 0 && (
                    <div>
                      <dt className="text-xs text-muted-foreground">You bring</dt>
                      <dd className="text-foreground">{evaluation.matches.join(' · ')}</dd>
                    </div>
                  )}
                  {evaluation.gaps.length > 0 && (
                    <div>
                      <dt className="text-xs text-muted-foreground">They also want</dt>
                      <dd className="text-foreground">{evaluation.gaps.join(' · ')}</dd>
                    </div>
                  )}
                </dl>
              )}
            </section>
          )}
          </div>

          {facts.length > 0 && (
            <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 border-y border-border py-4 sm:grid-cols-3">
              {facts.map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="text-sm font-medium text-foreground">{v}</dd>
                </div>
              ))}
            </dl>
          )}




          {(meta?.tech_stack?.length || meta?.required_skills?.length) ? (
            <div className="mt-5 space-y-3">
              {meta?.tech_stack && meta.tech_stack.length > 0 && (
                <div>
                  <h3 className="mb-1.5 text-xs text-muted-foreground">Stack</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {meta.tech_stack.map((item) => (
                      <Chip key={item} size="sm" tone={hasSkill(estimate?.skills_have, item) ? 'good' : 'neutral'}>{hasSkill(estimate?.skills_have, item) && <Check aria-label="You have this" />}{item}</Chip>
                    ))}
                  </div>
                </div>
              )}
              {meta?.required_skills && meta.required_skills.length > 0 && (
                <div>
                  <h3 className="mb-1.5 text-xs text-muted-foreground">Skills they ask for</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {meta.required_skills.map((s) => (
                      <Chip key={s} size="sm" tone={hasSkill(estimate?.skills_have, s) ? 'good' : 'neutral'}>{hasSkill(estimate?.skills_have, s) && <Check aria-label="You have this" />}{s}</Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          <div className="mt-6">
            {members.length > 1 && (
              <section aria-labelledby="locations-title" className="mb-6">
                <h3 id="locations-title" className="mb-2 flex items-center gap-1.5 text-sm font-medium text-foreground"><MapPin className="size-4" aria-hidden="true" />Open in {Math.max(current.group_size ?? 0, members.length)} locations</h3>
                <ul className="grid gap-x-6 sm:grid-cols-2">
                  {members.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-3 border-b border-border py-1.5 text-sm">
                      <span className="min-w-0 truncate">{m.location}</span>
                      <a href={m.url} target="_blank" rel="noopener noreferrer" onClick={() => noteApplyTap(m.id)} aria-label={`Apply in ${m.location}`} className="inline-flex shrink-0 items-center gap-1 font-medium text-primary-text underline-offset-4 hover:underline">Apply<ExternalLink className="size-3" /></a>
                    </li>
                  ))}
                </ul>
              </section>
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
                    <ReactMarkdown rehypePlugins={[rehypeRaw, rehypeSanitize]}>{description}</ReactMarkdown>
                  </div>
                )}
                {detailQuota && <QuotaNotice className={cn('max-w-md rounded-md border border-border-strong', description && 'mt-6')} />}
              </>
            ) : (
              <p className="text-base text-muted-foreground">
                No description from the employer. Read the posting on {credit ? credit.text.replace('via ', '') : `${current.company}'s site`}.
              </p>
            )}
          </div>
        </div>
      </article>

      <AppliedPrompt key={current.id} job={current} />
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <ReportModal jobId={current.id} jobTitle={current.title} isOpen={showReportModal} onClose={() => setShowReportModal(false)} onReportSuccess={() => markReported(current.id)} />
    </>
  );
}
