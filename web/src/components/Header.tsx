import { NavLink, Link } from 'react-router-dom';
import { Logo } from './Logo';
import { AccountMenu } from './account/AccountMenu';
import { useStoredApplications } from '../lib/useStoredApplications';
import { useExtensionStatus } from '../lib/useExtensionStatus';
import { groupFollowUps } from '../lib/followups';
import { cn } from '../lib/utils';
import { LINKS } from '../config/links';
import { useAuth } from '../context/AuthContext';

export const NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/matches', label: 'For you', end: false },
  { to: '/pipeline', label: 'Pipeline', end: false },
  { to: '/drafts', label: 'Drafts', end: false },
  { to: '/profile', label: 'Profile', end: false },
  { to: '/settings', label: 'Settings', end: false },
] as const;
// What a signed-out visitor can open, and what a signed-in one also sees after their own pages.
const PUBLIC_NAV = [
  { to: '/jobs', label: 'Jobs', end: false },
  { to: '/companies', label: 'Companies', end: false },
  { to: '/skills', label: 'Skills', end: false },
  { to: '/insights', label: 'Insights', end: false },
  { to: '/analytics', label: 'Job market', end: false },
] as const;

export function Header() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const extension = useExtensionStatus();
  const { session, loading } = useAuth();

  return (
    <header className="shrink-0 z-30 w-full border-b border-border bg-background">
      <div className="mx-auto flex h-16 w-full max-w-[1920px] items-center justify-between gap-6 px-4 sm:px-8">
        <div className="flex items-center gap-10">
          <Link to={session ? '/jobs' : '/'} className="flex items-center" aria-label="CareerAgent home">
            <Logo />
          </Link>
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
            {(session || loading ? [...NAV, PUBLIC_NAV[3]] : PUBLIC_NAV).map((item) => (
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

        <div className="flex items-center gap-2">
          {/* About lives in the footer; the header links the blog (hosted build only: self-hosted has no blog). */}
          {import.meta.env.VITE_APP_MODE !== 'selfhosted' && (
            <Link
              to="/blog"
              className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Blog
            </Link>
          )}
          {/* Job seekers get the help centre's getting-started guide; a self-hosted build (no help centre) gets a support email. */}
          {import.meta.env.VITE_APP_MODE !== 'selfhosted' ? (
            <Link
              to="/help/getting-started"
              className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Help
            </Link>
          ) : (
            <a
              href={LINKS.reportIssue}
              className="hidden md:max-lg:inline-flex xl:inline-flex h-8 items-center justify-center rounded-xs px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Report issue
            </a>
          )}
          {/* Only an invitation to install: once the extension is connected, Settings shows its state. */}
          {extension === false && (
            <>
            <div className="mx-2 hidden sm:block h-4 w-px bg-border" aria-hidden="true" />
            <Link
              to="/extension"
              className={cn(
                // Phones get the bottom tabs and no room for a status pill; Settings shows the extension state there.
                'hidden sm:inline-flex h-8 items-center gap-2 rounded-xs border px-3 text-sm font-medium transition-colors',
                'border-border-strong bg-card text-foreground hover:bg-muted'
              )}
              aria-label="Install the extension"
            >
              <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/60" />
              <span className="hidden whitespace-nowrap sm:max-lg:inline xl:inline">Install extension</span>
            </Link>
            </>
          )}
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
