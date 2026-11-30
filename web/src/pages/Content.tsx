import { Link, useParams } from 'react-router-dom';
import { NotFound } from './NotFound';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Page, PageHeader } from '../components/ui/page';
import { ARTICLES, findArticle } from '../lib/content';
import { SECTIONS, formatDate, type Section } from '../lib/articles';

export const linkClass = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
// The Legal pages' reading styles, plus the pieces markdown adds (ordered lists, links, code).
export const prose = 'text-[15px] leading-relaxed text-muted-foreground [&_h2]:mt-9 [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-foreground [&_h3]:mt-6 [&_h3]:font-medium [&_h3]:text-foreground [&_p]:mt-3 [&_p]:max-w-prose [&_ul]:mt-3 [&_ul]:space-y-2 [&_ul>li]:list-disc [&_ol]:mt-3 [&_ol]:space-y-2 [&_ol>li]:list-decimal [&_li]:ml-5 [&_li]:max-w-prose [&_strong]:font-medium [&_strong]:text-foreground [&_code]:rounded-xs [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em] [&_pre]:mt-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-4 [&_blockquote]:mt-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-4 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm [&_th]:border-b [&_th]:border-border-strong [&_th]:min-w-16 [&_th]:px-1.5 sm:[&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:align-bottom [&_th]:font-medium [&_th]:text-foreground [&_td]:border-b [&_td]:border-border [&_td]:min-w-16 [&_td]:px-1.5 sm:[&_td]:px-3 [&_td]:py-2 [&_td]:align-top';

// Site links route in the app; anything else opens in a new tab. No raw HTML: react-markdown escapes it without rehype-raw.
// Tables (remark-gfm) scroll sideways inside their own box, so a wide one never widens the page on a phone; a
// narrow one (four columns or so) fits a phone without scrolling.
export const components: Components = {
  table: ({ children }) => <div className="mt-4 overflow-x-auto"><table>{children}</table></div>,
  a: ({ href = '', children }) =>
    href.startsWith('/') ? <Link to={href} className={linkClass}>{children}</Link> : href.startsWith('#') ? <a href={href} className={linkClass}>{children}</a> : <a href={href} className={linkClass} target="_blank" rel="noreferrer">{children}</a>,
};

function Index({ section }: { section: Section }) {
  const { path, name, description } = SECTIONS[section];
  return (
    <Page>
      <PageHeader title={name} description={description} />
      <ul className="divide-y divide-border border-y border-border">
        {ARTICLES[section].map((art) => (
          <li key={art.slug}>
            <Link to={`${path}/${art.slug}`} className="block py-4 group">
              {section === 'blog' && <time dateTime={art.date} className="text-xs text-muted-foreground">{formatDate(art.date)}</time>}
              <span className="block font-medium text-foreground group-hover:underline underline-offset-4">{art.title}</span>
              <span className="mt-0.5 block text-sm text-muted-foreground max-w-prose">{art.description}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-8 text-sm text-muted-foreground">
        {section === 'help'
          ? <>Can’t find your answer? <Link to="/help/contact" className={linkClass}>Contact us</Link>. We also write on the <Link to="/blog" className={linkClass}>blog</Link>.</>
          : <>Subscribe with <a href="/blog/rss.xml" className={linkClass}>RSS</a>. Questions about the product live in the <Link to="/help" className={linkClass}>help centre</Link>.</>}
      </p>
    </Page>
  );
}

/** Every help article in `order`, the open one marked. */
function HelpTopics({ current }: { current: string }) {
  return (
    <ul className="space-y-0.5 text-sm">
      {ARTICLES.help.map((t) => (
        <li key={t.slug}>
          <Link
            to={`${SECTIONS.help.path}/${t.slug}`}
            aria-current={t.slug === current ? 'page' : undefined}
            className="block rounded-xs px-3 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground"
          >
            {t.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Article({ section }: { section: Section }) {
  const { slug } = useParams();
  const art = findArticle(section, slug);
  const { path, name } = SECTIONS[section];
  if (!art) return <NotFound />;
  const body = (
    <>
      <nav aria-label="Breadcrumb" className="mb-4 text-sm">
        <Link to={path} className="text-muted-foreground hover:text-foreground">← {name}</Link>
      </nav>
      <article>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">{art.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {section === 'blog' ? <time dateTime={art.date}>{formatDate(art.date)}</time> : <>Updated <time dateTime={art.updated}>{formatDate(art.updated)}</time></>}
        </p>
        <div className={`mt-6 ${prose}`}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{art.body}</ReactMarkdown>
        </div>
      </article>
      {section === 'help' && art.slug !== 'contact' && (
        <p className="mt-12 border-t border-border pt-6 text-sm text-muted-foreground">
          Still stuck? <Link to="/help/contact" className={linkClass}>Contact us</Link> or browse the <Link to="/help" className={linkClass}>help centre</Link>.
        </p>
      )}
    </>
  );
  // key: a new article opens at its top, not at the last one's scroll position.
  if (section !== 'help') return <Page key={art.slug}>{body}</Page>;
  // Help: the topic list in a left column on large screens, the article centred in the space beside it; on smaller
  // screens the list folds into a "Help topics" disclosure above the article.
  return (
    <Page key={art.slug} width="full">
      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-12">
        <nav aria-label="Help topics" className="hidden lg:block">
          <div className="sticky top-8">
            <p className="mb-2 px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Help topics</p>
            <HelpTopics current={art.slug} />
          </div>
        </nav>
        <div className="mx-auto w-full min-w-0 max-w-[800px]">
          <details className="group mb-6 rounded-md border border-border lg:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden">
              Help topics
              <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-45">+</span>
            </summary>
            <nav aria-label="Help topics" className="border-t border-border p-1.5">
              <HelpTopics current={art.slug} />
            </nav>
          </details>
          {body}
        </div>
      </div>
    </Page>
  );
}

export const HelpIndex = () => <Index section="help" />;
export const HelpArticle = () => <Article section="help" />;
export const BlogIndex = () => <Index section="blog" />;
export const BlogPost = () => <Article section="blog" />;
