import { Link, useLocation } from 'react-router-dom';

const item = 'hover:text-foreground transition-colors';
const LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/refund', label: 'Cancellation and refunds' },
  { to: '/shipping', label: 'Shipping' },
  { to: '/contact', label: 'Contact' },
] as const;

/** The site's links, in one order, for both footers. */
function FooterLinks() {
  const hosted = import.meta.env.VITE_APP_MODE !== 'selfhosted';
  return (
    <>
      <span className="text-foreground">CareerAgent</span>
      <Link to="/about" className={item}>About</Link>
      <Link to="/pricing" className={item}>Pricing</Link>
      {hosted && <Link to="/help/getting-started" className={item}>Help</Link>}
      {hosted && <Link to="/blog" className={item}>Blog</Link>}
      {LEGAL.map((l) => <Link key={l.to} to={l.to} className={item}>{l.label}</Link>)}
      <Link to="/portals" className={item}>Companies we index</Link>
      {hosted && <Link to="/extension" className={item}>Extension</Link>}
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
      <div className="mx-auto flex w-full max-w-[1920px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-5 sm:px-8">
        <FooterLinks />
      </div>
    </footer>
  );
}

const WORKSPACES = ['/jobs', '/matches', '/pipeline'];

/** Jobs, For you and Pipeline fill the screen: the same links as SiteFooter on one scrollable line, above the phone tab bar. */
export function WorkspaceFooter() {
  const { pathname } = useLocation();
  if (!WORKSPACES.some((w) => pathname === w || pathname.startsWith(`${w}/`))) return null;
  return (
    <footer className="shrink-0 mb-[calc(3.5rem+env(safe-area-inset-bottom))] border-t border-border text-xs text-muted-foreground lg:mb-0">
      <nav aria-label="Site" className="no-scrollbar mx-auto flex w-full max-w-[1920px] items-center gap-x-5 overflow-x-auto whitespace-nowrap px-4 py-3 sm:px-8">
        <FooterLinks />
      </nav>
    </footer>
  );
}
