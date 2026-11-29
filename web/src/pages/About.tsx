import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';
import { FRONT_DOOR } from '../components/SiteFooter';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** Why it exists, where the jobs come from and a pointer to the privacy policy. */
export function About() {
  const { hash } = useLocation();
  // Deep links such as /about#privacy land on the section once it has rendered.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <Page>
      <PageHeader
        title="Why I built CareerAgent"
        description="Job hunting should feel like finding the right door, not shouting into a crowd."
      />

      <div className="max-w-[68ch] space-y-10">
        <section aria-labelledby="story-title" className="scroll-mt-6">
          <h2 id="story-title" className="text-lg font-medium text-foreground">The itch</h2>
          <div className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">
            <p>
              I was looking for my next role the way most of us do: Naukri in one tab, LinkedIn in another, a few company
              pages in a third. Every evening the same ritual. Scroll, filter, open a posting, realise it is a repost of
              something I already rejected, or a role that closed weeks ago, or a “match” that had nothing to do with me.
              Then copy the same details into yet another form.
            </p>
            <p>
              None of it was built around the person looking for work. It took hours, and at the end of them I still did
              not know which jobs were actually worth my evening.
            </p>
            <p>
              So I built the tool I wished existed, first for myself. When it started to work, I realised everyone I know
              who has job-hunted would want the same thing.
            </p>
          </div>
        </section>

        <section aria-labelledby="want-title" className="scroll-mt-6">
          <h2 id="want-title" className="text-lg font-medium text-foreground">What I wanted</h2>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
            <li><span className="text-foreground">The real source.</span> Jobs from the employer’s own career page, not a copy of a copy.</li>
            <li><span className="text-foreground">One honest list.</span> Postings that are still open, searchable in plain words, ranked by how well they fit you.</li>
            <li><span className="text-foreground">To know before I apply.</span> What the role asks for, what I already have and what is missing, before I spend an hour on it.</li>
            <li><span className="text-foreground">Less typing.</span> A resume tailored to the posting in your own words, a cover letter that sounds like you, and forms filled for you.</li>
            <li><span className="text-foreground">Nothing lost.</span> Every job I saved or applied to, with a reminder to follow up, in one place on every device.</li>
          </ul>
        </section>

        <section aria-labelledby="how-title" className="scroll-mt-6">
          <h2 id="how-title" className="text-lg font-medium text-foreground">How it works for you</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            You tell it who you are once. It reads company career sites around the clock, drops what has closed, and
            shows you what fits first. Open a job and see where you match and where you do not. Tailor your resume, draft
            the letter, let the extension fill the form, and track it all in your pipeline. You stay in charge of every
            application. CareerAgent never applies on your behalf. See our{' '}
            <Link to="/methodology" className={a}>ranking methodology</Link> for how filters, estimate ranking, and AI reviews work.
          </p>
        </section>

        <section aria-labelledby="fair-title" className="scroll-mt-6">
          <h2 id="fair-title" className="text-lg font-medium text-foreground">Fair by design</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Searching, filtering, tracking and autofill are free, always. The AI parts cost real money to run, so they are
            paid for with credits: a small free allowance, and Pro as a single payment with no subscription and nothing to
            cancel. No ads, no selling your data, no recruiters paying to be placed above you. It is built to work for
            the person job-hunting, and nobody else.
          </p>
        </section>

        <section aria-labelledby="open-title" className="scroll-mt-6">
          <h2 id="open-title" className="text-lg font-medium text-foreground">Open source</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            The code is public at{' '}
            <a href={FRONT_DOOR} target="_blank" rel="noopener noreferrer" className={a}>github.com/koteshrv/career-agent</a>:
            the API, web app and crawler under AGPL-3.0, the browser extension and tooling under MIT. You can read how the
            ranking works, report a bug, or skip the hosted service and run your own copy with{' '}
            <code className="font-mono text-foreground">docker compose up</code>, with your own AI key. A copy you run
            keeps its data on your computer. This hosted site is the same code, run as a service.
          </p>
        </section>

        <section aria-labelledby="index-title" className="scroll-mt-6">
          <h2 id="index-title" className="text-lg font-medium text-foreground">Where the jobs come from</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Straight from employers’ own career sites, not job boards or recruiters. Postings are checked regularly, and roles
            that close are removed. See something wrong? Report it from the job page. You can browse{' '}
            <Link to="/companies" className={a}>every employer we index</Link>.
          </p>
        </section>

        <p className="text-sm text-muted-foreground">
          If it saves you a few evenings, or lands you the job, it did what I built it for. Tell me what is missing: it is
          one person building this, and I read everything sent through <Link to="/contact" className={a}>contact</Link>.
        </p>
      </div>

      <section id="privacy" aria-labelledby="privacy-title" className="mt-10 max-w-[68ch] scroll-mt-6">
        <h2 id="privacy-title" className="text-lg font-medium text-foreground">How your data is handled</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your resume PDF is stored, encrypted, only if you keep it in your account, and a bounded excerpt (up to 6,000 characters; the first ~2,000 are used for matching)
          of the resume text is stored with the account profile and used only to compute the matching embedding (also sent to the embedding model provider),
          deletable by deleting the account. We never sell your data, show ads or apply to jobs for you. The extension shares only anonymous job-board signals, never your name, email or resume. The code is public, so you can check all of this. The{' '}
          <Link to="/privacy" className={a}>privacy policy</Link> has the full detail, including what an account stores and how to delete it,
          and the <Link to="/terms" className={a}>terms of service</Link> cover the paid plans.
        </p>
      </section>
    </Page>
  );
}
