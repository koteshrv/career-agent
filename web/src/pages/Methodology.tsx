import { Link } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/**
 * How CareerAgent filters, ranks, and evaluates jobs against candidate profiles.
 * Explains the three stages: filters, deterministic estimate ranking, and optional AI review.
 */
export function Methodology() {
  return (
    <Page>
      <PageHeader
        title="Ranking methodology"
        description="How CareerAgent finds, filters, ranks, and evaluates jobs from company career sites."
      />

      <div className="max-w-[68ch] space-y-10 text-sm leading-relaxed text-muted-foreground">
        <section aria-labelledby="overview-title">
          <h2 id="overview-title" className="text-lg font-medium text-foreground">Overview</h2>
          <p className="mt-2">
            CareerAgent indexes live jobs scraped directly from employers' career sites.
            Instead of treating job matching as a black box, every candidate view runs through three distinct,
            transparent steps: hard filters, deterministic estimate ranking, and optional deep AI review.
          </p>
        </section>

        <section aria-labelledby="step-1-title" className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-foreground">Step 1</span>
            <h2 id="step-1-title" className="text-lg font-medium text-foreground">Candidate filters</h2>
          </div>
          <p>
            Matching begins by filtering out jobs that do not fit your basic requirements. Filters are applied
            first across the entire live index before any ranking or scoring takes place.
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><span className="text-foreground">Location and workplace:</span> Country, preferred cities, and workplace types (remote, hybrid, or on-site).</li>
            <li><span className="text-foreground">Experience level:</span> Roles filtered to match your career stage and years of experience.</li>
            <li><span className="text-foreground">Exclusions:</span> Specific job titles, keywords, or employers you choose to omit.</li>
            <li><span className="text-foreground">Target roles:</span> Titles and functional categories relevant to your search.</li>
          </ul>
          <p>
            Only postings that satisfy all your active filters move forward to the ranking stage.
          </p>
        </section>

        <section aria-labelledby="step-2-title" className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-foreground">Step 2</span>
            <h2 id="step-2-title" className="text-lg font-medium text-foreground">Estimate ranking</h2>
          </div>
          <p>
            Once filters are applied, surviving postings receive a deterministic match estimate.
            This is not an LLM reading each job posting. It is a fast, reproducible scoring calculation
            built on five weighted signals:
          </p>

          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <h3 className="text-base font-medium text-foreground">Deterministic scoring formula</h3>
            <ul className="space-y-2 text-sm">
              <li className="flex justify-between border-b border-border pb-1.5">
                <span className="font-medium text-foreground">Skills match</span>
                <span className="font-mono text-foreground">50%</span>
              </li>
              <li className="flex justify-between border-b border-border pb-1.5">
                <span className="font-medium text-foreground">Target title match</span>
                <span className="font-mono text-foreground">30%</span>
              </li>
              <li className="flex justify-between border-b border-border pb-1.5">
                <span className="font-medium text-foreground">Experience level</span>
                <span className="font-mono text-foreground">20%</span>
              </li>
              <li className="flex justify-between border-b border-border pb-1.5">
                <span className="text-muted-foreground">Similarity bonus</span>
                <span className="text-muted-foreground">Small positive adjustment</span>
              </li>
              <li className="flex justify-between">
                <span className="text-muted-foreground">Seniority penalty</span>
                <span className="text-muted-foreground">Deduction for seniority mismatch</span>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-base font-medium text-foreground">Default feed vs. Rank everything</h3>
            <p>
              <span className="text-foreground font-medium">Default feed:</span> By default, the search feed evaluates
              the closest ~1,000 jobs identified through search queries and profile embeddings. This provides an instant,
              responsive list for everyday browsing.
            </p>
            <p>
              <span className="text-foreground font-medium">Rank everything:</span> Instead of stopping
              at the nearest 1,000 search results, Rank everything is on every plan and runs skill-overlap match scoring in the background.
              Free scores the best 1,000 skill and title matches for your profile, Plus the best 5,000. Pro scores every job in your location (no cap)
              (often 100,000 to 300,000 postings). The resume-match bonus (up to +10 points, ordering only) applies to every plan, and no plan uses an AI reading of each job for this step.
              See "How ranking works" below for what is stored and when it re-runs.
            </p>
          </div>

          <div id="how-ranking-works" className="rounded-xl border border-border bg-card p-5 space-y-2">
            <h4 className="text-sm font-semibold text-foreground">How ranking works</h4>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li><span className="text-foreground">What is scored:</span> jobs inside your profile's own filters (country, work mode, cities, excludes, experience), by skills, target title and experience, plus a resume-match bonus of up to 10 points that only affects ordering.</li>
              <li><span className="text-foreground">Depth by plan:</span> Free scores the best 1,000 skill and title matches for your profile, Plus the best 5,000 (both fast). Pro scores every job in your location (no cap).</li>
              <li><span className="text-foreground">What is stored:</span> your top 10,000 matches. Everything is scored once in the background, so later opens are instant, and new jobs are scored as they arrive.</li>
              <li><span className="text-foreground">What re-scores:</span> editing your profile, at most once every 10 minutes per user. Extra edits fold into the next run.</li>
              <li><span className="text-foreground">The limit:</span> the toolbar filters only narrow within your stored list. They cannot reach jobs outside it; change your profile filters to widen it.</li>
            </ul>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-2">
            <h4 className="text-sm font-semibold text-foreground">Wait times and build limits</h4>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>The first run shows a progress bar while you browse the default list. Free (1,000 matches) and Plus (5,000) finish faster than Pro (every job in your location (no cap)).</li>
              <li>Builds run in the background on the server, so you can keep browsing jobs while your build processes.</li>
              <li>After that, your ranking is stored and opens instantly. Editing your profile re-scores, at most once every 10 minutes per user; extra edits fold into the next run.</li>
            </ul>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-2">
            <h4 className="text-sm font-semibold text-foreground">In our test on sample profiles</h4>
            <p className="text-sm">
              In our own test on three sample profiles, the default view's top 50 averaged ~84 and ~94 on two broad
              profiles versus ~99.6 and 100 for the full ranking.
            </p>
            <p className="text-sm text-muted-foreground">
              Because broad search feeds cap candidates at the first 1,000 vector neighbors, some postings that match
              all skills and experience are left unranked. Scoring the full filtered pool surfaces those top matches.
            </p>
          </div>
        </section>

        <section aria-labelledby="step-3-title" className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-foreground">Step 3</span>
            <h2 id="step-3-title" className="text-lg font-medium text-foreground">Optional AI review</h2>
          </div>
          <p>
            AI review is separate from estimate ranking and Rank everything. While estimate ranking uses a deterministic
            formula across thousands of jobs, AI review performs an in-depth reading of an individual posting.
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><span className="text-foreground">Full description analysis:</span> A large language model reads the entire posting text alongside your profile and resume.</li>
            <li><span className="text-foreground">Specific feedback:</span> It returns a 0 to 100 match score, a verdict (Apply, Maybe, or Skip), a list of qualifications you bring, and specific gaps the employer asks for.</li>
            <li><span className="text-foreground">Credit-based:</span> Each review costs half an AI credit. Free accounts include credits each month; Plus and Pro passes include 200 and 400 credits respectively.</li>
          </ul>
        </section>

        <section aria-labelledby="validation-title" className="space-y-3">
          <h2 id="validation-title" className="text-lg font-medium text-foreground">How accurate is the estimate?</h2>
          <p>
            We compared the estimate with an independent reading of each posting, on 70 random live jobs for each of three
            sample profiles (backend, frontend, data/ML). This is a small, early check, not a benchmark. The reference
            scores were written by an AI model acting as a recruiter, not by hiring outcomes, and the profiles are synthetic.
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><span className="text-foreground">Ordering:</span> rank correlation between the estimate and the AI reading was 0.71 (backend), 0.61 (frontend) and 0.46 (data/ML). That is a moderate match: useful for narrowing thousands of jobs, not a substitute for a review.</li>
            <li><span className="text-foreground">Typical gap:</span> the estimate differs from the AI score by 13 to 17 points on average.</li>
            <li><span className="text-foreground">Top of the list:</span> about 10 to 11 of the AI's top 20 jobs also appear in the estimate's top 20, but only 2 to 5 of the top 10 agree.</li>
            <li><span className="text-foreground">Rank all:</span> every plan uses the same formula; Free scores the best 1,000 matches, Plus the best 5,000 and Pro scores every job in your location (no cap). The best fits are usually in the list but rarely at the very top, so scan further down and run AI review on a handful. Plans otherwise differ in AI credits and tools.</li>
            <li><span className="text-foreground">Where it errs:</span> it over-rewards keyword overlap (for example React Native for a web profile) and misses deal-breakers such as clearances and seniority. It under-rates plain matches whose descriptions word skills differently.</li>
          </ul>
          <p>
            Use the estimate to shortlist, then run AI review on the jobs you care about. The scoring code and its notes are
            public: <a href="https://github.com/koteshrv/career-agent/blob/main/api/docs/RANKING.md" target="_blank" rel="noopener noreferrer" className={a}>api/docs/RANKING.md</a>.
          </p>
        </section>

        <section aria-labelledby="summary-title" className="border-t border-border pt-6">
          <h2 id="summary-title" className="text-lg font-medium text-foreground">Questions and details</h2>
          <p className="mt-2">
            Read our <Link to="/help/match-scores" className={a}>guide on match scores</Link> for everyday usage,
            check <Link to="/pricing" className={a}>pricing</Link> for plan allowances, or read our{' '}
            <Link to="/about" className={a}>About page</Link> to learn how our index is maintained.
          </p>
        </section>
      </div>
    </Page>
  );
}
