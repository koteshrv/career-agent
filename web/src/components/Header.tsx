import { NavLink, Link } from 'react-router-dom';
import { Logo } from './Logo';
import { AccountMenu } from './account/AccountMenu';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { groupFollowUps } from '../lib/followups';
import { cn } from '../lib/utils';
import { LINKS } from '../config/links';

export const NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/matches', label: 'For you', end: false },
  { to: '/pipeline', label: 'Pipeline', end: false },
  { to: '/drafts', label: 'Drafts', end: false },
  { to: '/profile', label: 'Profile', end: false },
  { to: '/settings', label: 'Settings', end: false },
] as const;

export function Header() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const extension = useExtensionStatus();

  return (
    <header className="shrink-0 z-30 w-full border-b border-border bg-background">
      <div className="mx-auto flex h-16 w-full max-w-[1360px] items-center justify-between gap-6 px-4 sm:px-8">
        <div className="flex items-center gap-10">
          <Link to="/jobs" className="flex items-center" aria-label="CareerAgent home">
            <Logo />
          </Link>
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-xs px-3 text-sm font-medium transition-colors',
                    isActive ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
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

        <div className="flex items-center gap-1">
          <Link
            to="/about"
            className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            About
          </Link>
          {/* Job seekers get the help centre's contact page; a self-hosted build (no help centre) keeps GitHub issues. */}
          {import.meta.env.VITE_APP_MODE !== 'selfhosted' ? (
            <Link
              to="/help/contact"
              className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Help
            </Link>
          ) : (
            <a
              href={LINKS.newIssue}
              target="_blank"
              rel="noreferrer"
              className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Report issue
            </a>
          )}
          <div className="mx-2 hidden sm:block h-4 w-px bg-border" aria-hidden="true" />
          <Link
            to="/settings"
            className={cn(
              // Phones get the bottom tabs and no room for a status pill; Settings shows the extension state there.
              'hidden sm:inline-flex h-8 items-center gap-2 rounded-xs border px-3 text-sm font-medium transition-colors',
              extension ? 'border-border bg-card text-foreground hover:bg-muted' : 'border-border-strong bg-card text-foreground hover:bg-muted'
            )}
            aria-label={extension === null ? 'Checking extension' : extension ? 'Extension connected. Open settings' : 'Extension not connected. Open settings'}
          >
            <span aria-hidden="true" className={cn('size-2 rounded-full', extension ? 'bg-dot-green' : extension === null ? 'bg-border-strong' : 'bg-muted-foreground/60')} />
            <span className="hidden whitespace-nowrap sm:max-lg:inline xl:inline">{extension === null ? 'Extension' : extension ? 'Extension connected' : 'Install extension'}</span>
          </Link>
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
