import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import useSWR from 'swr';
import { Page } from '../components/ui/page';
import { JobRow, JobRowSkeleton } from '../components/JobRow';
import { fetcher, type JobsResponse } from '../lib/api';
import { CITY_PAGES, SKILL_PAGES, landing } from '../lib/seoPages';
import { useDocumentMeta } from '../lib/docMeta';

/** /jobs/react/bengaluru: a pre-filtered list with a short intro, linking into the full search. The same URL is also built as static HTML for crawlers. */
export function SkillCity() {
  const { skill = '', city = '' } = useParams();
  const page = landing(skill, city);
  const navigate = useNavigate();
  useDocumentMeta(page?.title ?? null, page?.description ?? null);
  const qs = page ? new URLSearchParams({ q: page.skill.q ?? page.skill.name, location: `${page.city.name}, India`, limit: '20' }) : null;
  const { data, error } = useSWR<JobsResponse>(qs ? `/v1/jobs?${qs}` : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  if (!page) return <Navigate to="/jobs" replace />;

  return (
    <Page width="wide">
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">{page.h1}</h1>
      <p className="mt-3 max-w-[72ch] text-base text-muted-foreground">{page.intro}</p>
      <p className="mt-3">
        <Link to={page.searchHref} className="font-medium text-primary-text underline underline-offset-4">Search all {page.skill.name} jobs in {page.city.name} with filters</Link>
      </p>
      <ul className="mt-6 max-w-[820px] rounded-md border border-border bg-card" aria-busy={!data && !error}>
        {!data && !error && Array.from({ length: 5 }, (_, i) => <JobRowSkeleton key={i} />)}
        {data?.jobs.map((j) => <JobRow key={j.id} job={j} selected={false} href={`/jobs/${j.id}`} onSelect={(job) => navigate(`/jobs/${job.id}`)} />)}
      </ul>
      {error && <p className="mt-4 text-sm text-muted-foreground">The list could not load right now. <Link to={page.searchHref} className="underline underline-offset-4">Open the search</Link> instead.</p>}
      {data && data.jobs.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No open {page.skill.name} roles in {page.city.name} right now. Try the full search.</p>}
      <nav aria-label="Related searches" className="mt-10 grid gap-6 sm:grid-cols-2">
        <div>
          <h2 className="text-sm font-medium text-foreground">{page.skill.name} jobs in other cities</h2>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {CITY_PAGES.filter((c) => c.slug !== page.city.slug).map((c) => <li key={c.slug}><Link className="text-muted-foreground underline underline-offset-4 hover:text-foreground" to={`/jobs/${page.skill.slug}/${c.slug}`}>{c.name}</Link></li>)}
          </ul>
        </div>
        <div>
          <h2 className="text-sm font-medium text-foreground">More jobs in {page.city.name}</h2>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {SKILL_PAGES.filter((s) => s.slug !== page.skill.slug).slice(0, 14).map((s) => <li key={s.slug}><Link className="text-muted-foreground underline underline-offset-4 hover:text-foreground" to={`/jobs/${s.slug}/${page.city.slug}`}>{s.name}</Link></li>)}
          </ul>
        </div>
      </nav>
    </Page>
  );
}
