import { Link, useParams } from 'react-router-dom';
import useSWR from 'swr';
import { Page } from '../components/ui/page';
import { Skeleton } from '../components/ui/skeleton';
import { API_BASE_URL, ApiError } from '../lib/api';
import { useDocumentMeta } from '../lib/docMeta';
import { NotFound } from './NotFound';

type KC = { key: string; count: number };
type Q = Record<string, string>;
const jobsHref = (q: Q) => `/jobs?${new URLSearchParams(q)}`;
const label = (s: string) => s.replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());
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
function Bars({ title, rows, href }: { title: string; rows?: KC[]; href: (k: string) => string }) {
  if (rows && rows.length === 0) return null;
  const max = Math.max(1, ...(rows ?? []).map((r) => r.count));
  return (
    <section className="min-w-0">
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      <ul className="mt-2 space-y-1.5">
        {!rows && Array.from({ length: 5 }, (_, i) => <li key={i}><Skeleton className="h-7 w-full" /></li>)}
        {rows?.slice(0, 10).map((r) => (
          <li key={r.key}>
            <Link to={href(r.key)} className="relative flex items-center justify-between gap-3 overflow-hidden rounded-sm bg-muted px-2 py-1 text-sm hover:text-foreground">
              <span aria-hidden="true" className="absolute inset-y-0 left-0 bg-primary/20" style={{ width: `${(r.count / max) * 100}%` }} />
              <span className="relative truncate text-foreground">{label(r.key)}</span>
              <span className="relative shrink-0 tabular-nums text-muted-foreground">{n(r.count)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Shell({ h1, sub, jobs, search, loading, failed, children }: { h1: string; sub?: string; jobs?: number; search?: string; loading: boolean; failed: boolean; children?: React.ReactNode }) {
  return (
    <Page width="wide">
      {loading ? <Skeleton className="h-9 w-2/3 max-w-md" /> : <h1 className="text-3xl font-semibold tracking-tight text-foreground">{h1}</h1>}
      {jobs != null && <p className="mt-3 text-base text-muted-foreground">{n(jobs)} open {sub ?? 'jobs'}.{search && <> <Link to={search} className="font-medium text-primary-text underline underline-offset-4">Browse them</Link></>}</p>}
      {loading && <Skeleton className="mt-3 h-5 w-64" />}
      {failed && <p className="mt-4 text-sm text-muted-foreground">The numbers could not load right now. <Link to="/jobs" className="underline underline-offset-4">Browse jobs</Link> instead.</p>}
      <div className="mt-8 grid gap-8 md:grid-cols-2 xl:grid-cols-3">{children}</div>
    </Page>
  );
}

interface Company { name: string; slug: string; jobs: number; top_skills: KC[]; top_cities: KC[]; top_roles: KC[]; by_category: KC[]; by_seniority: KC[] }
export function CompanyPage() {
  const { slug = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Company>(`companies/${enc(slug)}`);
  useDocumentMeta(d ? `${d.name} jobs and hiring: ${n(d.jobs)} open roles | CareerAgent` : null, d ? `${n(d.jobs)} open roles at ${d.name}. Top skills: ${d.top_skills.slice(0, 4).map((s) => s.key).join(', ')}. Top cities: ${d.top_cities.slice(0, 3).map((s) => s.key).join(', ')}.` : null);
  if (notFound) return <NotFound />;
  const co = d?.name ?? '';
  return (
    <Shell h1={`${co} jobs`} jobs={d?.jobs} sub={`roles at ${co}`} search={d && jobsHref({ company: d.name })} loading={!d && !failed} failed={failed}>
      <Bars title="Top skills" rows={d?.top_skills} href={(k) => `/skills/${enc(k)}`} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ company: co, location: k })} />
      <Bars title="Top roles" rows={d?.top_roles} href={(k) => jobsHref({ company: co, q: k })} />
      <Bars title="By category" rows={d?.by_category} href={(k) => `/insights/${enc(k)}`} />
      <Bars title="By seniority" rows={d?.by_seniority} href={(k) => jobsHref({ company: co, seniority: k })} />
    </Shell>
  );
}

export function CompaniesIndex() {
  const { data, failed } = useStat<Company[]>('companies?limit=100');
  useDocumentMeta('Companies hiring in India | CareerAgent', 'The companies with the most open roles on CareerAgent, with their top skills and cities.');
  return (
    <Shell h1="Companies hiring" loading={!data && !failed} failed={failed}>
      <Bars title="Most open roles" rows={data?.map((c) => ({ key: c.name, count: c.jobs }))} href={(k) => `/companies/${enc(data?.find((c) => c.name === k)?.slug ?? k)}`} />
    </Shell>
  );
}

interface Skill { skill: string; jobs: number; related_skills: KC[]; top_companies: KC[]; top_cities: KC[]; by_seniority: KC[] }
export function SkillPage() {
  const { skill = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Skill>(`skills/${enc(skill)}`);
  useDocumentMeta(d ? `${d.skill} jobs: ${n(d.jobs)} open roles | CareerAgent` : null, d ? `${n(d.jobs)} open ${d.skill} roles. Top hiring companies: ${d.top_companies.slice(0, 3).map((s) => s.key).join(', ')}. Related skills: ${d.related_skills.slice(0, 3).map((s) => s.key).join(', ')}.` : null);
  if (notFound) return <NotFound />;
  const s = d?.skill ?? skill;
  return (
    <Shell h1={`${s} jobs`} jobs={d?.jobs} sub={`${s} roles`} search={jobsHref({ skills: s })} loading={!d && !failed} failed={failed}>
      <Bars title="Top companies" rows={d?.top_companies} href={(k) => `/companies/${enc(k.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}`} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ skills: s, location: k })} />
      <Bars title="Related skills" rows={d?.related_skills} href={(k) => `/skills/${enc(k)}`} />
      <Bars title="By seniority" rows={d?.by_seniority} href={(k) => jobsHref({ skills: s, seniority: k })} />
    </Shell>
  );
}

export function SkillsIndex() {
  const { data, failed } = useStat<{ skill: string; jobs: number }[]>('skills');
  useDocumentMeta('Skills in demand | CareerAgent', 'The skills named in the most open job postings, with the companies and cities hiring for each.');
  return (
    <Shell h1="Skills in demand" loading={!data && !failed} failed={failed}>
      <Bars title="Most requested" rows={data?.slice(0, 10).map((r) => ({ key: r.skill, count: r.jobs }))} href={(k) => `/skills/${enc(k)}`} />
      <section className="min-w-0 md:col-span-2">
        <h2 className="text-sm font-medium text-foreground">All skills</h2>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {data?.map((r) => <li key={r.skill}><Link className="text-muted-foreground underline underline-offset-4 hover:text-foreground" to={`/skills/${enc(r.skill)}`}>{r.skill}</Link></li>)}
        </ul>
      </section>
    </Shell>
  );
}

interface Sector { category: string; jobs: number; top_skills: KC[]; top_roles: KC[]; top_companies: KC[]; top_cities: KC[] }
export function InsightPage() {
  const { category = '' } = useParams();
  const { data: d, notFound, failed } = useStat<Sector>(`sectors/${enc(category)}`);
  const c = label(d?.category ?? category);
  useDocumentMeta(d ? `${c} jobs: skills, roles and companies hiring | CareerAgent` : null, d ? `${n(d.jobs)} open ${c} roles. Top skills: ${d.top_skills.slice(0, 4).map((s) => s.key).join(', ')}.` : null);
  if (notFound) return <NotFound />;
  const q = { job_category: d?.category ?? category };
  return (
    <Shell h1={`${c} jobs`} jobs={d?.jobs} sub={`${c} roles`} search={jobsHref(q)} loading={!d && !failed} failed={failed}>
      <Bars title="Top skills" rows={d?.top_skills} href={(k) => `/skills/${enc(k)}`} />
      <Bars title="Top roles" rows={d?.top_roles} href={(k) => jobsHref({ ...q, q: k })} />
      <Bars title="Top companies" rows={d?.top_companies} href={(k) => `/companies/${enc(k.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}`} />
      <Bars title="Top cities" rows={d?.top_cities} href={(k) => jobsHref({ ...q, location: k })} />
    </Shell>
  );
}

// ponytail: fixed list; /v1/stats has no category index endpoint. Add one when categories change often.
const CATEGORIES = ['engineering', 'data', 'design', 'product', 'marketing', 'sales', 'finance', 'operations', 'hr', 'support'];
export function InsightsIndex() {
  useDocumentMeta('Job market insights by category | CareerAgent', 'Skills, roles, companies and cities for each job category.');
  return (
    <Page width="wide">
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">Insights by category</h1>
      <ul className="mt-6 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {CATEGORIES.map((c) => <li key={c}><Link to={`/insights/${c}`} className="block rounded-md border border-border bg-card px-4 py-3 text-foreground hover:bg-muted">{label(c)}</Link></li>)}
      </ul>
    </Page>
  );
}
