import { Link, useLocation } from 'react-router-dom';
import { version as APP_VERSION } from '../../package.json';
import { LINKS } from '../config/links';

const item = 'hover:text-foreground transition-colors';
const LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/refund', label: 'Refunds' },
  { to: '/shipping', label: 'Shipping' },
  { to: '/contact', label: 'Contact' },
] as const;

/**
 * One quiet row of site links at the bottom of scrolling pages, at the
 * header's width on every page. The only place the repo and community links appear. The full-height workspaces get the compact
 * strip (WorkspaceFooter) instead.
 */
export function SiteFooter() {
  return (
    <footer className="border-t border-border text-xs text-muted-foreground">
      <div className="mx-auto flex w-full max-w-[1920px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-5 sm:px-8">
        <span className="text-foreground">CareerAgent</span>
        <Link to="/about" className={item}>About</Link>
        <Link to="/pricing" className={item}>Pricing</Link>
        {import.meta.env.VITE_APP_MODE !== 'selfhosted' && <Link to="/help" className={item}>Help</Link>}
        {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
        <Link to="/portals" className={item}>Companies we index</Link>
        <a href={LINKS.webRepo} target="_blank" rel="noreferrer" className={item}>GitHub</a>
        <a href={LINKS.selfHostRepo} target="_blank" rel="noreferrer" className={item}>Self-host on GitHub</a>
        <a href={LINKS.discord} target="_blank" rel="noreferrer" className={item}>Discord</a>
        <span className="sm:ml-auto">v{APP_VERSION} &middot; Open source, MIT license</span>
      </div>
    </footer>
  );
}

const WORKSPACES = ['/jobs', '/matches', '/pipeline'];

/** Jobs, For you and Pipeline fill the screen, so their legal links sit in one line under them, above the phone tab bar. */
export function WorkspaceFooter() {
  const { pathname } = useLocation();
  if (!WORKSPACES.some((w) => pathname === w || pathname.startsWith(`${w}/`))) return null;
  return (
    <footer className="shrink-0 mb-[calc(3.5rem+env(safe-area-inset-bottom))] border-t border-border text-xs text-muted-foreground lg:mb-0">
      <nav aria-label="Legal" className="no-scrollbar mx-auto flex w-full max-w-[1920px] items-center gap-x-4 overflow-x-auto whitespace-nowrap px-4 py-2 sm:px-8">
        {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
        <Link to="/pricing" className={item}>Pricing</Link>
        <Link to="/about" className={item}>About</Link>
      </nav>
    </footer>
  );
}
