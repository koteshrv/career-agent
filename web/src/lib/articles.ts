/**
 * Help and blog articles: markdown files in content/help and content/blog with a small frontmatter block.
 * No imports, so scripts/build-content.mjs (the static HTML for crawlers) runs the same code in node.
 */
export interface ArticleMeta { title: string; description: string; date: string; updated: string; order: number; hidden?: boolean; label?: string }
export interface Article extends ArticleMeta { slug: string; body: string }
export type Section = 'help' | 'blog' | 'docs';

export const SECTIONS: Record<Section, { path: string; name: string; description: string }> = {
  help: { path: '/help', name: 'Help centre', description: 'How CareerAgent works: jobs, match scores, AI features, the browser extension, your pipeline and privacy.' },
  blog: { path: '/blog', name: 'Blog', description: 'Notes from the people building CareerAgent on job searching in India and how hiring systems really work.' },
  docs: { path: '/docs', name: 'Self-hosting docs', description: 'Run CareerAgent on your own computer with Docker Compose: install, choose an AI, connect the Chrome extension, crawl job boards, configure, update, back up and troubleshoot.' },
};

/** The document title for an article, the same in the static HTML and the app. */
export const articleTitle = (section: Section, title: string) => `${title} | CareerAgent ${{ help: 'Help', blog: 'Blog', docs: 'Docs' }[section]}`;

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
  return { slug, title: meta.title, description: meta.description, date: meta.date, updated: meta.updated || meta.date, order: Number(meta.order) || 0, ...(meta.hidden === 'true' && { hidden: true }), ...(meta.label && { label: meta.label }), body: m[2].trim() };
}

/** Drops articles marked `hidden: true` while the app is free (BETA_FREE): their pages describe plans and billing. */
export const shown = (list: Article[], free: boolean) => list.filter((a) => !(a.hidden && free));

/** Help and docs by `order`, blog newest first. */
export const sortArticles = (section: Section, list: Article[]) =>
  [...list].sort((a, b) => (section === 'blog' ? b.date.localeCompare(a.date) : a.order - b.order) || a.title.localeCompare(b.title));

/** "18 October 2026" for a YYYY-MM-DD date, whatever the reader's time zone. */
export const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// Self-hosting docs: the markdown lives in the repo's docs/self-hosting/ (read at build time, one source for GitHub and the site).
// Links between pages are relative so they work on GitHub; on the site they become /docs/<slug>, and any other repo file a GitHub URL.
export const DOCS_REPO = 'https://github.com/koteshrv/career-agent';
const DOCS_DIR = 'docs/self-hosting';
/** "Edit this page on GitHub" target for a docs page. */
export const docsEditUrl = (slug: string) => `${DOCS_REPO}/blob/main/${DOCS_DIR}/${slug}.md`;

/** Where a link written in a docs page points on the site. Absolute, root-relative and #fragment links are unchanged. */
export function docsHref(href: string): string {
  if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return href;
  const cut = href.search(/[#?]/);
  const file = cut < 0 ? href : href.slice(0, cut);
  const rest = cut < 0 ? '' : href.slice(cut);
  const parts = DOCS_DIR.split('/');
  for (const seg of file.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  const path = parts.join('/');
  const m = new RegExp(`^${DOCS_DIR}/([^/]+)\\.md$`).exec(path);
  if (m && m[1] !== 'README') return `/docs/${m[1]}${rest}`;
  return `${DOCS_REPO}/${/\.[a-z0-9]+$/i.test(path) ? 'blob' : 'tree'}/main/${path}${rest}`;
}

/** GitHub-style heading id: "Use your CLI: the bridge" is "use-your-cli-the-bridge". */
const slugify = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
/** Ids in page order; a repeated heading gets -1, -2 ... like GitHub. */
const slugger = () => {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = slugify(text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
};

/** The ## and ### headings of a page with their ids, for the "on this page" list. Skips fenced code. */
export function docHeadings(body: string): { level: 2 | 3; text: string; id: string }[] {
  const id = slugger();
  const out: { level: 2 | 3; text: string; id: string }[] = [];
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (!m) continue;
    const text = m[2].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_]/g, '');
    const heading = id(text);
    if (m[1].length === 2 || m[1].length === 3) out.push({ level: m[1].length as 2 | 3, text, id: heading });
  }
  return out;
}

interface MdNode { type: string; url?: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> }
const plain = (n: MdNode): string => n.value ?? (n.children ?? []).map(plain).join('');
/** remark plugin for docs pages: ids on headings (matching docHeadings) and docsHref on every link. */
export const remarkDocs = () => (tree: MdNode) => {
  const id = slugger();
  const walk = (n: MdNode) => {
    if (n.type === 'link' && n.url) n.url = docsHref(n.url);
    if (n.type === 'heading') n.data = { ...n.data, hProperties: { id: id(plain(n)) } };
    n.children?.forEach(walk);
  };
  walk(tree);
};
