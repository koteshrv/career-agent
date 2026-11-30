import { BETA_FREE } from './beta';
import { shown, parseArticle, sortArticles, articleTitle, SECTIONS, type Article, type Section } from './articles';

const load = (section: Section, files: Record<string, string>) =>
  sortArticles(section, shown(Object.entries(files).map(([path, raw]) => parseArticle(path.replace(/^.*\/|\.md$/g, ''), raw)), BETA_FREE));

// The self-hosted build has no help, blog or docs, so it bundles none of the articles.
export const ARTICLES: Record<Section, Article[]> = import.meta.env.VITE_APP_MODE === 'selfhosted' ? { help: [], blog: [], docs: [] } : {
  help: load('help', import.meta.glob<string>('/content/help/*.md', { query: '?raw', import: 'default', eager: true })),
  blog: load('blog', import.meta.glob<string>('/content/blog/*.md', { query: '?raw', import: 'default', eager: true })),
  // Outside web/: the markdown GitHub shows, so the docs have one source (vite.config.ts lets the dev server read ../docs).
  docs: load('docs', import.meta.glob<string>('../../../docs/self-hosting/*.md', { query: '?raw', import: 'default', eager: true })),
};

export const findArticle = (section: Section, slug: string | undefined) => ARTICLES[section].find((a) => a.slug === slug);

/** Title and description for a /help, /blog or /docs path, for SEOUpdater; null for any other path. */
export function contentMeta(pathname: string): { title: string; description: string } | null {
  const m = /^\/(help|blog|docs)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!m) return null;
  const section = m[1] as Section;
  if (!m[2]) return { title: `${SECTIONS[section].name} | CareerAgent`, description: SECTIONS[section].description };
  const a = findArticle(section, m[2]);
  return a ? { title: articleTitle(section, a.title), description: a.description } : null;
}
