import { NavLink, Link, useLocation } from 'react-router-dom';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';
import { Logo } from './Logo';
import { AccountMenu } from './account/AccountMenu';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { groupFollowUps } from '../lib/followups';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';

// Jobs is the one ranked list (it replaced For you); Profile, Settings and My documents (Drafts) live in the avatar menu.
export const NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/pipeline', label: 'Pipeline', end: false },
] as const;
// What a signed-out visitor can open, and what a signed-in one also sees after their own pages.
const PUBLIC_NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/companies', label: 'Companies', end: false },
  { to: '/analytics', label: 'Market', end: false },
] as const;

export function Header() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const extension = useExtensionStatus();
  const { session, loading } = useAuth();
  const { pathname } = useLocation();

  return (
    <header className="shrink-0 z-30 w-full border-b border-border bg-background">
      <div className={cn('mx-auto flex min-h-16 w-full max-w-[1760px] items-center justify-between gap-6 px-4 sm:px-6 xl:px-10',
        // Jobs, 1100px up: logo | search | account as 1fr / centre / 1fr, so the search sits on the viewport axis whatever the side groups weigh.
        pathname.startsWith('/jobs') && 'min-[1100px]:grid min-[1100px]:grid-cols-[1fr_minmax(0,min(21vw,440px))_1fr] xl:grid-cols-[1fr_minmax(0,min(26vw,440px))_1fr] min-[1100px]:gap-4'
      )}>
        <div className="flex items-center gap-4 xl:gap-10">
          <Link to={session ? '/jobs' : '/'} className="flex items-center" aria-label="CareerAgent home">
            <Logo />
          </Link>
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
            {(session || loading ? [NAV[0], NAV[1], PUBLIC_NAV[1], PUBLIC_NAV[2]] : PUBLIC_NAV).map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-xs px-2 xl:px-3 text-sm font-medium transition-colors',
                    isActive || (item.to === '/analytics' && /^\/(skills|insights|open)/.test(pathname)) ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
                  )
                }
              >
                {item.label}
                {item.to === '/pipeline' && dueCount > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground tabular-nums" aria-label={`${dueCount} follow-ups due`}>
                    {dueCount}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
        </div>

        {pathname.startsWith('/jobs') && <div id="header-search" className="relative hidden min-w-0 min-[1100px]:block" />}
        <div className="flex shrink-0 items-center gap-2 min-[1100px]:justify-self-end">
          {/* Blog and Help live in the footer. */}
          {/* Only an invitation to install: once the extension is connected, Settings shows its state. */}
          {extension === false && (
            <>
            <div className="mx-2 hidden sm:block h-4 w-px bg-border" aria-hidden="true" />
            <a
              href={EXTENSION_INSTALL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                // Phones get the bottom tabs and no room for a status pill; Settings shows the extension state there.
                'hidden sm:inline-flex h-8 items-center gap-2 rounded-xs border px-3 text-sm font-medium transition-colors',
                'border-border-strong bg-card text-foreground hover:bg-muted'
              )}
              aria-label="Install the extension"
            >
              <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/60" />
              <span className="hidden whitespace-nowrap sm:max-lg:inline xl:inline">Install extension</span>
            </a>
            </>
          )}
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
