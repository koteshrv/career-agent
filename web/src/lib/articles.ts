/**
 * Help and blog articles: markdown files in content/help and content/blog with a small frontmatter block.
 * No imports, so scripts/build-content.mjs (the static HTML for crawlers) runs the same code in node.
 */
export interface ArticleMeta { title: string; description: string; date: string; updated: string; order: number; hidden?: boolean }
export interface Article extends ArticleMeta { slug: string; body: string }
export type Section = 'help' | 'blog';

export const SECTIONS: Record<Section, { path: string; name: string; description: string }> = {
  help: { path: '/help', name: 'Help centre', description: 'How CareerAgent works: jobs, match scores, AI features, the browser extension, your pipeline and privacy.' },
  blog: { path: '/blog', name: 'Blog', description: 'Notes from the people building CareerAgent on job searching in India and how hiring systems really work.' },
};

/** The document title for an article, the same in the static HTML and the app. */
export const articleTitle = (section: Section, title: string) => `${title} | CareerAgent ${section === 'help' ? 'Help' : 'Blog'}`;

/** `---\nkey: value\n---\nbody`. Values may be wrapped in double quotes. Throws on a file without frontmatter, so a bad file fails the build. */
export function parseArticle(slug: string, raw: string): Article {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`${slug}: missing frontmatter`);
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  for (const key of ['title', 'description', 'date'] as const) if (!meta[key]) throw new Error(`${slug}: frontmatter needs ${key}`);
  return { slug, title: meta.title, description: meta.description, date: meta.date, updated: meta.updated || meta.date, order: Number(meta.order) || 0, ...(meta.hidden === 'true' && { hidden: true }), body: m[2].trim() };
}

/** Drops articles marked `hidden: true` while the app is free (BETA_FREE): their pages describe plans and billing. */
export const shown = (list: Article[], free: boolean) => list.filter((a) => !(a.hidden && free));

/** Help by `order`, blog newest first. */
export const sortArticles = (section: Section, list: Article[]) =>
  [...list].sort((a, b) => (section === 'help' ? a.order - b.order : b.date.localeCompare(a.date)) || a.title.localeCompare(b.title));

/** "18 October 2026" for a YYYY-MM-DD date, whatever the reader's time zone. */
export const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
