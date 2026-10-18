import { Link, useLocation } from 'react-router-dom';

const item = 'hover:text-foreground transition-colors';
const LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/refund', label: 'Cancellation and refunds' },
  { to: '/shipping', label: 'Shipping' },
  { to: '/contact', label: 'Contact' },
] as const;

/**
 * One quiet row of site links at the bottom of scrolling pages, at the
 * header's width on every page. The full-height workspaces get the compact
 * strip (WorkspaceFooter) instead.
 */
export function SiteFooter() {
  return (
    <footer className="border-t border-border text-xs text-muted-foreground">
      <div className="mx-auto flex w-full max-w-[1920px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-5 sm:px-8">
        <span className="text-foreground">CareerAgent</span>
        <Link to="/about" className={item}>About</Link>
        <Link to="/pricing" className={item}>Pricing</Link>
        {import.meta.env.VITE_APP_MODE !== 'selfhosted' && <Link to="/help/getting-started" className={item}>Help</Link>}
        {import.meta.env.VITE_APP_MODE !== 'selfhosted' && <Link to="/blog" className={item}>Blog</Link>}
        {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
        <Link to="/portals" className={item}>Companies we index</Link>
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
