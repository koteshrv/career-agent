import { MarketTabs } from '../components/MarketTabs';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import useSWR from 'swr';
import { Page } from '../components/ui/page';
import { Skeleton } from '../components/ui/skeleton';
import { API_BASE_URL, ApiError } from '../lib/api';
import { useDocumentMeta } from '../lib/docMeta';
import { CATEGORIES } from '../lib/searchFilters';
import { skillName } from '../lib/skillName';
import { NotFound } from './NotFound';

type KC = { key: string; count: number };
type Q = Record<string, string>;
const jobsHref = (q: Q) => `/jobs?${new URLSearchParams(q)}`;
const label = (s: string) => CATEGORIES[s] ?? s.replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());
const n = (x: number) => x.toLocaleString('en-IN');
const enc = encodeURIComponent;

/** Public endpoints: no session JWT, so no bot check before the numbers show. */
const get = async (url: string) => {
  const res = await fetch(API_BASE_URL + url);
  if (!res.ok) throw new ApiError(res.status, null, false, '');
  return res.json();
};

function useStat<T>(path: string) {
  const { data, error } = useSWR<T>(`/v1/stats/${path}`, get, { revalidateOnFocus: false, shouldRetryOnError: false });
  return { data, notFound: error instanceof ApiError && error.status === 404, failed: !!error && !(error instanceof ApiError && error.status === 404) };
}

/** Horizontal bars; each row links where `href` says. Widths are relative to the largest count. */
function Bars({ title, rows, href, fmt = label, limit = 10 }: { title: string; rows?: KC[]; href: (k: string) => string; fmt?: (k: string) => string; limit?: number }) {
  if (rows && rows.length === 0) return null;
  const max = Math.max(1, ...(rows ?? []).map((r) => r.count));
  return (
    <section className="min-w-0">
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      <ul className="mt-2 space-y-1.5">
        {!rows && Array.from({ length: 5 }, (_, i) => <li key={i}><Skeleton className="h-7 w-full" /></li>)}
        {rows?.slice(0, limit).map((r) => (
          <li key={r.key}>
            <Link to={href(r.key)} className="relative flex items-center justify-between gap-3 overflow-hidden rounded-sm bg-muted px-2 py-1 text-sm hover:text-foreground">
              <span aria-hidden="true" className="absolute inset-y-0 left-0 bg-primary/20" style={{ width: `${(r.count / max) * 100}%` }} />
              <span className="relative truncate text-foreground">{fmt(r.key)}</span>
              <span className="relative shrink-0 tabular-nums text-foreground/80">{n(r.count)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Shell({
  h1,
  sub,
  jobs,
  search,
  loading,
  failed,
  children,
  about,
  aboutSource,
  showAboutSkeleton,
}: {
  h1: string;
  sub?: string;
  jobs?: number;
  search?: string;
  loading: boolean;
  failed: boolean;
  children?: React.ReactNode;
  about?: string;
  aboutSource?: string;
  showAboutSkeleton?: boolean;
}) {
  return (
    <Page width="wide">
      <MarketTabs />
      {loading ? <Skeleton className="h-9 w-2/3 max-w-md" /> : <h1 className="text-3xl font-semibold tracking-tight text-foreground">{h1}</h1>}
      {jobs != null && <p className="mt-3 text-base text-muted-foreground">{n(jobs)} open {sub ?? 'jobs'}.{search && <> <Link to={search} className="font-medium text-primary-text underline underline-offset-4">Browse them</Link></>}</p>}
      {loading && <Skeleton className="mt-3 h-5 w-64" />}
      {failed && <p className="mt-4 text-sm text-muted-foreground">The numbers could not load right now. <Link to="/jobs" className="underline underline-offset-4">Browse jobs</Link> instead.</p>}
      {showAboutSkeleton && loading && (
        <div className="mt-6 rounded-lg border border-border/60 bg-card p-4 sm:p-5" aria-hidden="true">
          <Skeleton className="mb-2.5 h-3.5 w-16" />
          <Skeleton className="mb-2 h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      )}
      {!loading && about && (
        <section aria-labelledby="about-heading" className="mt-6 rounded-lg border border-border/60 bg-card p-4 sm:p-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 id="about-heading" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">About</h2>
            {aboutSource && (
              <span className="text-xs text-muted-foreground/75">
                {aboutSource === 'computed' ? 'Synthesized from index' : `Source: ${aboutSource}`}
              </span>
            )}
          </div>
          <p className="text-sm font-normal leading-relaxed text-foreground/90">{about}</p>
        </section>
      )}
      <div className="mt-8 grid gap-8 md:grid-cols-2 xl:grid-cols-3">{children}</div>
    </Page>
  );
}

interface Company {
  name: string;
  slug: string;
  jobs: number;
  top_skills: KC[];
  top_cities: KC[];
  top_roles: KC[];
  by_category: KC[];
  by_seniority: KC[];
  about?: string;
  about_source?: string;
}

export function CompanyPage() {
  const { slug = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Company>(`companies/${enc(slug)}`);
  useDocumentMeta(
    d ? `${d.name} jobs and hiring: ${n(d.jobs)} open jobs | CareerAgent` : null,
    d
      ? (d.about || `${n(d.jobs)} open jobs at ${d.name}. Top skills: ${d.top_skills.slice(0, 4).map((s) => s.key).join(', ')}. Top cities: ${d.top_cities.slice(0, 3).map((s) => s.key).join(', ')}.`)
      : null
  );
  if (notFound) return <NotFound />;
  const co = d?.name ?? '';
  return (
    <Shell
      h1={`${co} jobs`}
      jobs={d?.jobs}
      sub={`roles at ${co}`}
      search={d && jobsHref({ company: d.name })}
      loading={!d && !failed}
      failed={failed}
      about={d?.about}
      aboutSource={d?.about_source}
      showAboutSkeleton={true}
    >
      <Bars title="Top skills" rows={d?.top_skills} href={(k) => `/skills/${enc(k)}`} fmt={skillName} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ company: co, location: k })} />
      <Bars title="Top roles" rows={d?.top_roles} href={(k) => jobsHref({ company: co, q: k })} />
      <Bars title="By category" rows={d?.by_category} href={(k) => `/insights/${enc(k)}`} fmt={label} />
      <Bars title="By seniority" rows={d?.by_seniority} href={(k) => jobsHref({ company: co, seniority: k })} />
    </Shell>
  );
}

/** The companies with the most open jobs, for the Market page: ten rows, then 25 more each time, from one /stats/companies fetch. */
export function CompaniesHiring() {
  const { data, failed } = useStat<Company[]>('companies?limit=100');
  const [shown, setShown] = useState(10);
  if (failed) return null;
  return (
    <div>
      <Bars title="Companies hiring" limit={shown} rows={data?.map((c) => ({ key: c.name, count: c.jobs }))} href={(k) => `/companies/${enc(data?.find((c) => c.name === k)?.slug ?? k)}`} />
      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        {data && shown < data.length && <button type="button" onClick={() => setShown((x) => x + 25)} className="font-medium text-primary-text underline underline-offset-4 cursor-pointer">Show more</button>}
        <Link to="/companies" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">See all companies</Link>
      </div>
    </div>
  );
}

interface Skill { skill: string; jobs: number; related_skills: KC[]; top_companies: KC[]; top_cities: KC[]; by_seniority: KC[] }
export function SkillPage() {
  const { skill = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Skill>(`skills/${enc(skill)}`);
  useDocumentMeta(d ? `${skillName(d.skill)} jobs: ${n(d.jobs)} open jobs | CareerAgent` : null, d ? `${n(d.jobs)} open ${skillName(d.skill)} jobs. Top hiring companies: ${d.top_companies.slice(0, 3).map((s) => s.key).join(', ')}. Related skills: ${d.related_skills.slice(0, 3).map((s) => s.key).join(', ')}.` : null);
  if (notFound) return <NotFound />;
  const s = d?.skill ?? skill;
  const nm = skillName(s);
  return (
    <Shell h1={`${nm} jobs`} jobs={d?.jobs} sub={`${nm} roles`} search={jobsHref({ skills: s })} loading={!d && !failed} failed={failed}>
      <Bars title="Top companies" rows={d?.top_companies} href={(k) => `/companies/${enc(k.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}`} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ skills: s, location: k })} />
      <Bars title="Related skills" rows={d?.related_skills} href={(k) => `/skills/${enc(k)}`} fmt={skillName} />
      <Bars title="By seniority" rows={d?.by_seniority} href={(k) => jobsHref({ skills: s, seniority: k })} />
    </Shell>
  );
}

const rowCls = 'flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function SkillsIndex() {
  const { data, failed } = useStat<{ skill: string; jobs: number }[]>('skills');
  const [q, setQ] = useState('');
  useDocumentMeta('Skills in demand | CareerAgent', 'The skills named in the most open job postings, with the companies and cities hiring for each.');
  const needle = q.trim().toLowerCase();
  const shown = data?.filter((r) => !needle || r.skill.toLowerCase().includes(needle) || skillName(r.skill).toLowerCase().includes(needle));
  return (
    <Shell h1="Skills in demand" loading={!data && !failed} failed={failed}>
      <Bars title="Most requested" rows={data?.slice(0, 10).map((r) => ({ key: r.skill, count: r.jobs }))} href={(k) => `/skills/${enc(k)}`} fmt={skillName} />
      <section className="min-w-0 md:col-span-1 xl:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-foreground">All skills{data && <span className="ml-2 font-normal text-muted-foreground">{shown?.length === data.length ? data.length : `${shown?.length} of ${data.length}`}</span>}</h2>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills" aria-label="Search skills"
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-64" />
        </div>
        <ul className="mt-3 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 xl:grid-cols-3">
          {!data && !failed && Array.from({ length: 12 }, (_, i) => <li key={i}><Skeleton className="h-10 w-full" /></li>)}
          {shown?.map((r) => (
            <li key={r.skill}><Link to={`/skills/${enc(r.skill)}`} className={rowCls}>
              <span className="truncate text-foreground">{skillName(r.skill)}</span>
              <span className="shrink-0 tabular-nums text-foreground/80">{n(r.jobs)}</span>
            </Link></li>
          ))}
        </ul>
        {shown?.length === 0 && <p className="mt-3 text-sm text-muted-foreground">No skills match "{q}".</p>}
      </section>
    </Shell>
  );
}

interface Sector { category: string; jobs: number; top_skills: KC[]; top_roles: KC[]; top_companies: KC[]; top_cities: KC[] }
export function InsightPage() {
  const { category = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Sector>(`sectors/${enc(category)}`);
  const c = label(d?.category ?? category);
  useDocumentMeta(d ? `${c} jobs: skills, roles and companies hiring | CareerAgent` : null, d ? `${n(d.jobs)} open ${c} jobs. Top skills: ${d.top_skills.slice(0, 4).map((s) => s.key).join(', ')}.` : null);
  if (notFound) return <NotFound />;
  const q = { job_category: d?.category ?? category };
  return (
    <Shell h1={`${c} jobs`} jobs={d?.jobs} sub={`${c} roles`} search={jobsHref(q)} loading={!d && !failed} failed={failed}>
      <Bars title="Top skills" rows={d?.top_skills} href={(k) => `/skills/${enc(k)}`} fmt={skillName} />
      <Bars title="Top roles" rows={d?.top_roles} href={(k) => jobsHref({ ...q, q: k })} />
      <Bars title="Top companies" rows={d?.top_companies} href={(k) => `/companies/${enc(k.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}`} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ ...q, location: k })} />
    </Shell>
  );
}

export function InsightsIndex() {
  const { data, failed } = useStat<{ by_category?: { key: string; count: number }[] }>('overview');
  const loading = !data && !failed;
  useDocumentMeta('Job market insights by category | CareerAgent', 'Skills, roles, companies and cities for each job category.');
  return (
    <Page width="wide">
      <MarketTabs />
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">Insights by category</h1>
      {failed && <p className="mt-4 text-sm text-muted-foreground">The numbers could not load right now. <Link to="/jobs" className="underline underline-offset-4">Browse jobs</Link> instead.</p>}
      <ul className="mt-6 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {loading && Array.from({ length: 9 }, (_, i) => <li key={i}><Skeleton className="h-12 w-full" /></li>)}
        {(data?.by_category ?? []).map(({ key, count }) => <li key={key}><Link to={`/insights/${enc(key)}`} className="block rounded-md border border-border bg-card px-4 py-3 text-foreground hover:bg-muted">{label(key)} <span className="text-muted-foreground">({count.toLocaleString('en-IN')})</span></Link></li>)}
      </ul>
    </Page>
  );
}
