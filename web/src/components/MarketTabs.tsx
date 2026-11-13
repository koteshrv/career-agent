import { Link, useLocation } from 'react-router-dom';

const TABS = [['/analytics', 'Market'], ['/companies', 'Companies'], ['/skills', 'Skills'], ['/insights', 'Insights']] as const;
/** The Market pages' own index paths; detail pages (/skills/react) get no tab strip. */
export const MARKET_PATHS: string[] = TABS.map(([to]) => to);

/** One strip over the three market pages, so the top bar needs a single Market link. */
export function MarketTabs() {
  const { pathname } = useLocation();
  if (!MARKET_PATHS.includes(pathname)) return null;
  return (
    <nav aria-label="Explore" className="-mx-1 mb-6 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]">
      {TABS.map(([to, label]) => (
        <Link
          key={to} to={to} aria-current={to === pathname ? 'page' : undefined}
          className={`relative hit inline-flex h-8 shrink-0 items-center rounded-xs px-3 text-sm font-medium transition-colors ${to === pathname ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
        >{label}</Link>
      ))}
    </nav>
  );
}
