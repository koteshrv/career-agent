import { NavLink, Link, useLocation } from 'react-router-dom';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';
import { Logo } from './Logo';
import { AccountMenu } from './account/AccountMenu';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { canInstallExtension } from '../lib/extensionInstall';
import { groupFollowUps } from '../lib/followups';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { HOSTED, SELFHOST } from '../lib/mode';
import { StatusChip } from './selfhost/StatusChip';
import { GithubLink } from './GithubLink';
import { NotificationBell } from './NotificationBell';

// Jobs / For you are tabs in the list panel (Home.tsx); Profile, Settings and My documents (Drafts) live in the avatar menu.
export const NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/pipeline', label: 'Pipeline', end: false },
] as const;
// What a signed-out visitor can open, and what a signed-in one also sees after their own pages.
const PUBLIC_NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/analytics', label: 'Explore', end: false },
  { to: '/docs', label: 'Docs', end: false },
] as const;

export function Header() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const extension = useExtensionStatus();
  const { session, loading } = useAuth();
  const { pathname } = useLocation();

  return (
    <header className="shrink-0 z-30 w-full border-b border-border bg-background">
      <div className={cn('mx-auto flex min-h-16 w-full max-w-[1760px] items-center justify-between gap-2 sm:gap-6 px-4 sm:px-6 xl:px-10',
        // Jobs, 1280px up: logo | location, search and filters | account; the middle takes what the sides leave.
        /^\/(jobs|matches)/.test(pathname) && 'xl:grid xl:grid-cols-[1fr_minmax(0,760px)_1fr] xl:gap-6'
      )}>
        <div className="flex items-center gap-4 xl:gap-10">
          <Link to={session ? '/jobs' : '/'} className="flex items-center gap-1.5" aria-label="CareerAgent home">
            <Logo />
            <span className="hidden sm:inline shrink-0 whitespace-nowrap rounded-full border border-border px-1.5 text-[10px] leading-4 text-muted-foreground">{HOSTED ? 'Beta' : 'Self-hosted'}</span>
          </Link>
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
            {(session || loading ? [NAV[0], NAV[1], PUBLIC_NAV[1]] : HOSTED ? PUBLIC_NAV : PUBLIC_NAV.slice(0, 2)).map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-xs px-2 xl:px-3 text-sm font-medium transition-colors',
                    isActive || (item.to === '/analytics' && /^\/(skills|insights|open|companies)/.test(pathname)) ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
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

        {/^\/(jobs|matches)/.test(pathname) && <div id="header-search" className="relative hidden w-full min-w-0 xl:block" />}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2 xl:justify-self-end">
          <GithubLink />
          {/* Blog and Help live in the footer. */}
          {/* Only an invitation to install: once the extension is connected, Settings shows its state. */}
          {HOSTED && extension === false && canInstallExtension(navigator.userAgent) && (
            <>
            <div className="mx-2 hidden sm:block h-4 w-px bg-border" aria-hidden="true" />
            <a
              href={EXTENSION_INSTALL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                // Phones get the bottom tabs and no room for a status pill; Settings shows the extension state there.
                'hidden sm:inline-flex relative hit h-8 items-center gap-2 rounded-xs border px-3 text-sm font-medium transition-colors',
                'border-border-strong bg-card text-foreground hover:bg-muted'
              )}
              aria-label="Install the extension: autofill applications and track what you apply to"
              title="Chrome extension: fills in application forms for you and tracks what you apply to"
            >
              <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/60" />
              <span className="whitespace-nowrap">Autofill applications</span>
            </a>
            </>
          )}
          {SELFHOST && <StatusChip />}
          <NotificationBell />
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
