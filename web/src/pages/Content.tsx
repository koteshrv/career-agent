import { Link, useParams, Navigate } from 'react-router-dom';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Page, PageHeader } from '../components/ui/page';
import { ARTICLES, findArticle } from '../lib/content';
import { SECTIONS, formatDate, type Section } from '../lib/articles';

const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
// The Legal pages' reading styles, plus the pieces markdown adds (ordered lists, links, code).
const prose = 'text-[15px] leading-relaxed text-muted-foreground [&_h2]:mt-9 [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-foreground [&_h3]:mt-6 [&_h3]:font-medium [&_h3]:text-foreground [&_p]:mt-3 [&_p]:max-w-prose [&_ul]:mt-3 [&_ul]:space-y-2 [&_ul>li]:list-disc [&_ol]:mt-3 [&_ol]:space-y-2 [&_ol>li]:list-decimal [&_li]:ml-5 [&_li]:max-w-prose [&_strong]:font-medium [&_strong]:text-foreground [&_code]:rounded-xs [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em] [&_pre]:mt-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-4 [&_blockquote]:mt-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-4';

// Site links route in the app; anything else opens in a new tab. No raw HTML: react-markdown escapes it without rehype-raw.
const components: Components = {
  a: ({ href = '', children }) =>
    href.startsWith('/') ? <Link to={href} className={a}>{children}</Link> : <a href={href} className={a} target="_blank" rel="noreferrer">{children}</a>,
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
          ? <>Can’t find your answer? <Link to="/help/contact" className={a}>Contact us</Link>. We also write on the <Link to="/blog" className={a}>blog</Link>.</>
          : <>Subscribe with <a href="/blog/rss.xml" className={a}>RSS</a>. Questions about the product live in the <Link to="/help" className={a}>help centre</Link>.</>}
      </p>
    </Page>
  );
}

function Article({ section }: { section: Section }) {
  const { slug } = useParams();
  const art = findArticle(section, slug);
  const { path, name } = SECTIONS[section];
  if (!art) return <Navigate to={path} replace />;
  return (
    // key: a new article opens at its top, not at the last one's scroll position.
    <Page key={art.slug}>
      <nav aria-label="Breadcrumb" className="mb-4 text-sm">
        <Link to={path} className="text-muted-foreground hover:text-foreground">← {name}</Link>
      </nav>
      <article>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">{art.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {section === 'blog' ? <time dateTime={art.date}>{formatDate(art.date)}</time> : <>Updated <time dateTime={art.updated}>{formatDate(art.updated)}</time></>}
        </p>
        <div className={`mt-6 ${prose}`}>
          <ReactMarkdown components={components}>{art.body}</ReactMarkdown>
        </div>
      </article>
      {section === 'help' && art.slug !== 'contact' && (
        <p className="mt-12 border-t border-border pt-6 text-sm text-muted-foreground">
          Still stuck? <Link to="/help/contact" className={a}>Contact us</Link> or browse the <Link to="/help" className={a}>help centre</Link>.
        </p>
      )}
    </Page>
  );
}

export const HelpIndex = () => <Index section="help" />;
export const HelpArticle = () => <Article section="help" />;
export const BlogIndex = () => <Index section="blog" />;
export const BlogPost = () => <Article section="blog" />;
