import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

/** Where the jobs come from and a pointer to the privacy policy. */
export function About() {
  const { hash } = useLocation();
  // Deep links such as /about#privacy land on the section once it has rendered.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <Page>
      <PageHeader
        title="About CareerAgent"
        description="Jobs straight from company career sites, scored against your profile, with your application pipeline in one place."
      />

      <section aria-labelledby="index-title" className="scroll-mt-6">
        <h2 id="index-title" className="text-lg font-medium text-foreground">Where the jobs come from</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Straight from employers’ own career sites, not job boards or recruiters. Postings are checked regularly, and roles
          that close are removed. See something wrong? Report it from the job page. You can browse{' '}
          <Link to="/companies" className={a}>every employer we index</Link>.
        </p>
      </section>

      <section id="privacy" aria-labelledby="privacy-title" className="mt-10 scroll-mt-6">
        <h2 id="privacy-title" className="text-lg font-medium text-foreground">How your data is handled</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your resume PDF is stored, encrypted, only if you keep it in your account, and we never sell your data, show ads
          or apply to jobs for you. The extension’s community sharing is off until you turn it on. The{' '}
          <Link to="/privacy" className={a}>privacy policy</Link> has the full detail, including what an account stores and how to delete it,
          and the <Link to="/terms" className={a}>terms of service</Link> cover the paid plans.
        </p>
      </section>
    </Page>
  );
}
