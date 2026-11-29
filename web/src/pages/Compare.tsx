import { Link, useParams } from 'react-router-dom';
import { Page } from '../components/ui/page';
import { COMPARE_CHECKED, COMPARE_PAGES, compareMeta, findCompare } from '../lib/comparePages';
import { useDocumentMeta } from '../lib/docMeta';
import { NotFound } from './NotFound';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <section className="mt-9">
      <h2 className="text-lg font-medium text-foreground">{title}</h2>
      <ul className="mt-3 space-y-2 text-[15px] leading-relaxed text-muted-foreground">
        {items.map((t) => <li key={t} className="ml-5 max-w-prose list-disc">{t}</li>)}
      </ul>
    </section>
  );
}

/** /compare/<slug>: a plain, fair comparison. Also built as static HTML for crawlers (scripts/build-content.mjs). */
export function Compare() {
  const { slug } = useParams();
  const p = findCompare(slug);
  const meta = p ? compareMeta(p) : null;
  useDocumentMeta(meta?.title ?? null, meta?.description ?? null);
  if (!p) return <NotFound />;
  return (
    <Page>
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">CareerAgent and {p.name}</h1>
      <p className="mt-3 max-w-prose text-base leading-relaxed text-muted-foreground">{p.what}</p>
      <p className="mt-2 max-w-prose text-sm text-muted-foreground">
        What we say about {p.name} comes from its own site (<a className={a} href={p.source.href} target="_blank" rel="noreferrer">{p.source.label}</a>), read on {COMPARE_CHECKED}. Products change; check theirs before you decide.
      </p>
      <List title={`What ${p.name} does well`} items={p.theirs} />
      <List title="What CareerAgent does differently" items={p.ours} />
      <List title="Where CareerAgent is weaker" items={p.weaker} />
      <section className="mt-9">
        <h2 className="text-lg font-medium text-foreground">Which to pick</h2>
        <p className="mt-3 max-w-prose text-[15px] leading-relaxed text-muted-foreground"><strong className="font-medium text-foreground">{p.name}</strong> if {p.choose.them.charAt(0).toLowerCase() + p.choose.them.slice(1)}</p>
        <p className="mt-3 max-w-prose text-[15px] leading-relaxed text-muted-foreground"><strong className="font-medium text-foreground">CareerAgent</strong> if {p.choose.us.charAt(0).toLowerCase() + p.choose.us.slice(1)}</p>
        <p className="mt-3 max-w-prose text-[15px] leading-relaxed text-muted-foreground">They are not exclusive; many people use a tracker next to a search. Something here wrong or out of date? <Link to="/report" className={a}>Tell us</Link>.</p>
      </section>
      <nav aria-label="Other comparisons" className="mt-9 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
        <Link to="/jobs" className={a}>Search jobs</Link>
        {COMPARE_PAGES.filter((x) => x.slug !== p.slug).map((x) => <Link key={x.slug} to={`/compare/${x.slug}`} className="underline underline-offset-4 hover:text-foreground">vs {x.name}</Link>)}
      </nav>
    </Page>
  );
}
