import { Link, useLocation } from 'react-router-dom';
import { Wordmark } from './Logo';
import { HOSTED, SELFHOST } from '../lib/mode';

/** The self-host front door: compose file, docs, licence and privacy notes live there. */
export const FRONT_DOOR = 'https://github.com/koteshrv/career-agent';

const item = 'inline-flex items-center hover:text-foreground transition-colors max-lg:min-h-11';
const LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/contact', label: 'Contact' },
] as const;

/** The site's links, in one order, for both footers. */
function FooterLinks() {
  const hosted = HOSTED;
  // A local install has no marketing, billing or legal pages: its footer points at the project.
  if (SELFHOST) {
    return (
      <>
        <Wordmark />
        <a href={FRONT_DOOR} target="_blank" rel="noopener noreferrer" className={item}>Source</a>
        <a href="https://careeragent.fyi/docs" target="_blank" rel="noopener noreferrer" className={item}>Docs</a>
        <a href={`${FRONT_DOOR}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer" className={item}>AGPL-3.0</a>
        <a href={`${FRONT_DOOR}/blob/main/PRIVACY.md`} target="_blank" rel="noopener noreferrer" className={item}>Privacy</a>
        <a href={`${FRONT_DOOR}/issues`} target="_blank" rel="noopener noreferrer" className={item}>Issues</a>
      </>
    );
  }
  return (
    <>
      <Wordmark />
      <Link to="/about" className={item}>About</Link>
      <Link to="/methodology" className={item}>Methodology</Link>
      <Link to="/pricing" className={item}>Pricing</Link>
      {hosted && <Link to="/help/getting-started" className={item}>Help</Link>}
      {hosted && <Link to="/docs" className={item}>Docs</Link>}
      {hosted && <Link to="/blog" className={item}>Blog</Link>}
      {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
      <Link to="/status" className={item}>Status</Link>
      {hosted && <a href="https://discord.gg/NC8DDrZNn" target="_blank" rel="noopener noreferrer" className={item}>Discord</a>}
      {hosted && <a href={FRONT_DOOR} target="_blank" rel="noopener noreferrer" className={item}>GitHub</a>}
      {hosted && <a href={`${FRONT_DOOR}/issues`} target="_blank" rel="noopener noreferrer" className={item}>Report an issue</a>}
    </>
  );
}

/**
 * One quiet row of site links at the bottom of scrolling pages, at the header's width on every page. The full-height
 * workspaces show the same links in a slimmer, single-line strip (WorkspaceFooter).
 */
export function SiteFooter() {
  return (
    <footer className="border-t border-border text-xs text-muted-foreground">
      <div className="mx-auto flex w-full max-w-[1760px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-5 sm:px-6 xl:px-10">
        <FooterLinks />
      </div>
    </footer>
  );
}

const WORKSPACES = ['/jobs', '/matches', '/pipeline'];

/** Jobs, For you and Pipeline fill the screen: the same links as SiteFooter on one line. Not shown on a phone, where the tab bar is the whole bottom edge. */
export function WorkspaceFooter() {
  const { pathname } = useLocation();
  if (!WORKSPACES.some((w) => pathname === w || pathname.startsWith(`${w}/`))) return null;
  return (
    <footer className="hidden shrink-0 border-t border-border text-xs text-muted-foreground lg:block">
      <nav aria-label="Site" className="no-scrollbar mx-auto flex w-full max-w-[1760px] items-center gap-x-5 overflow-x-auto whitespace-nowrap px-4 py-3 sm:px-6 xl:px-10">
        <FooterLinks />
      </nav>
    </footer>
  );
}
