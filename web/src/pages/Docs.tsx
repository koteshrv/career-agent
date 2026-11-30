import { Children, isValidElement, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Pencil } from 'lucide-react';
import { NotFound } from './NotFound';
import { components as articleComponents, linkClass, prose } from './Content';
import { Page, PageHeader } from '../components/ui/page';
import { IconButton } from '../components/ui/icon-button';
import { ARTICLES, findArticle } from '../lib/content';
import { SECTIONS, docHeadings, docsEditUrl, formatDate, remarkDocs, DOCS_REPO } from '../lib/articles';

const text = (n: ReactNode): string =>
  typeof n === 'string' ? n : Array.isArray(n) ? n.map(text).join('') : isValidElement<{ children?: ReactNode }>(n) ? text(n.props.children) : '';

/** A code block with a Copy button. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const [done, setDone] = useState(false);
  const code = text(Children.toArray(children)).replace(/\n$/, '');
  return (
    <div className="relative mt-3">
      <pre style={{ marginTop: 0 }}>{children}</pre>
      <IconButton
        size="sm"
        label={done ? 'Copied' : 'Copy code'}
        className="absolute right-1.5 top-1.5 bg-muted"
        onClick={() => { void navigator.clipboard?.writeText(code).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {}); }}
      >
        {done ? <Check aria-hidden /> : <Copy aria-hidden />}
      </IconButton>
    </div>
  );
}

const components: Components = { ...articleComponents, pre: ({ children }) => <CodeBlock>{children}</CodeBlock> };

/** Every docs page in order, the open one marked and its headings listed under it. */
function DocsNav({ current }: { current?: string }) {
  const open = ARTICLES.docs.find((d) => d.slug === current);
  return (
    <ul className="space-y-0.5 text-sm">
      {ARTICLES.docs.map((d) => (
        <li key={d.slug}>
          <Link
            to={`${SECTIONS.docs.path}/${d.slug}`}
            aria-current={d.slug === current ? 'page' : undefined}
            className="block rounded-xs px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground"
          >
            {d.label ?? d.title}
          </Link>
          {open === d && (
            <ul className="mb-1 ml-3 mt-0.5 space-y-0.5 border-l border-border pl-2">
              {docHeadings(d.body).filter((h) => h.level === 2).map((h) => (
                <li key={h.id}><a href={`#${h.id}`} className="block rounded-xs px-2 py-1 text-xs text-muted-foreground hover:text-foreground">{h.text}</a></li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The list in a left column from lg, folded into a "Docs menu" disclosure above the page below it. */
function Layout({ current, children }: { current?: string; children: ReactNode }) {
  return (
    <Page key={current ?? 'index'} width="full">
      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-12">
        <nav aria-label="Docs" className="hidden lg:block">
          <div className="sticky top-8 max-h-[calc(100vh-6rem)] overflow-y-auto">
            <p className="mb-2 px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Self-hosting</p>
            <DocsNav current={current} />
          </div>
        </nav>
        <div className="mx-auto w-full min-w-0 max-w-[880px]">
          <details className="group mb-6 rounded-md border border-border lg:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
              Docs menu
              <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-45">+</span>
            </summary>
            <nav aria-label="Docs" className="border-t border-border p-1.5"><DocsNav /></nav>
          </details>
          {children}
        </div>
      </div>
    </Page>
  );
}

export function DocsIndex() {
  const { name, description } = SECTIONS.docs;
  return (
    <Layout>
      <PageHeader title={name} description={description} />
      <ul className="divide-y divide-border border-y border-border">
        {ARTICLES.docs.map((d) => (
          <li key={d.slug}>
            <Link to={`${SECTIONS.docs.path}/${d.slug}`} className="group block py-4">
              <span className="block font-medium text-foreground underline-offset-4 group-hover:underline">{d.title}</span>
              <span className="mt-0.5 block max-w-prose text-sm text-muted-foreground">{d.description}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-8 text-sm text-muted-foreground">
        The code, issues and a copy of these pages are on <a href={DOCS_REPO} className={linkClass} target="_blank" rel="noreferrer">GitHub</a>.
      </p>
    </Layout>
  );
}

export function DocsPage() {
  const { slug } = useParams();
  const { hash } = useLocation();
  const page = findArticle('docs', slug);
  // The page scrolls inside the app shell, and a Link to /docs/x#heading does not move it by itself.
  useEffect(() => { if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView(); }, [hash, slug]);
  if (!page) return <NotFound />;
  const i = ARTICLES.docs.indexOf(page);
  const [prev, next] = [ARTICLES.docs[i - 1], ARTICLES.docs[i + 1]];
  return (
    <Layout current={page.slug}>
      <nav aria-label="Breadcrumb" className="mb-4 text-sm text-muted-foreground">
        <Link to="/docs" className="hover:text-foreground">← {SECTIONS.docs.name}</Link>
      </nav>
      <article>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">{page.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">Updated <time dateTime={page.updated}>{formatDate(page.updated)}</time></p>
        <div className={`mt-6 ${prose} [&_h2]:scroll-mt-4 [&_h3]:scroll-mt-4`}>
          <ReactMarkdown remarkPlugins={[remarkGfm, remarkDocs]} components={components}>{page.body}</ReactMarkdown>
        </div>
      </article>
      <div className="mt-12 flex flex-wrap items-start justify-between gap-4 border-t border-border pt-6 text-sm">
        <div className="flex flex-col gap-1">
          {prev && <Link to={`/docs/${prev.slug}`} className={linkClass}>← {prev.label ?? prev.title}</Link>}
          {next && <Link to={`/docs/${next.slug}`} className={linkClass}>{next.label ?? next.title} →</Link>}
        </div>
        <a href={docsEditUrl(page.slug)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
          <Pencil className="size-3.5" aria-hidden />Edit this page on GitHub
        </a>
      </div>
    </Layout>
  );
}
