import { Link, useLocation } from 'react-router-dom';
import { Wordmark } from './Logo';

const item = 'inline-flex items-center hover:text-foreground transition-colors max-lg:min-h-11';
const LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/contact', label: 'Contact' },
] as const;

/** The site's links, in one order, for both footers. */
function FooterLinks() {
  const hosted = import.meta.env.VITE_APP_MODE !== 'selfhosted';
  return (
    <>
      <Wordmark />
      <Link to="/about" className={item}>About</Link>
      <Link to="/methodology" className={item}>Methodology</Link>
      <Link to="/pricing" className={item}>Pricing</Link>
      {hosted && <Link to="/help/getting-started" className={item}>Help</Link>}
      {hosted && <Link to="/blog" className={item}>Blog</Link>}
      {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
      <Link to="/companies" className={item}>Companies</Link>
      <Link to="/analytics" className={item}>Market</Link>
      <Link to="/status" className={item}>Status</Link>
      {hosted && <Link to="/report" className={item}>Report a problem</Link>}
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
