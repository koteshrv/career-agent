import { useEffect, useRef, useState } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { Sparkles, Briefcase, KanbanSquare, PenLine, Ellipsis, Building2, LogIn, Lightbulb, ChartBar } from 'lucide-react';
import { useStoredApplications } from '../lib/useStoredApplications';
import { groupFollowUps } from '../lib/followups';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';

const HOSTED = import.meta.env.VITE_APP_MODE !== 'selfhosted';

const TABS = [
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/matches', label: 'For you', icon: Sparkles },
  { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare },
  { to: '/drafts', label: 'Drafts', icon: PenLine },
] as const;
// Signed out there is no For you, Pipeline or Drafts to show: the bar is the public pages and Sign in.
const SIGNED_OUT_TABS = [
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/insights', label: 'Insights', icon: Lightbulb },
  { to: '/analytics', label: 'Market', icon: ChartBar },
  { to: '/signin', label: 'Sign in', icon: LogIn },
] as const;
// What does not fit in five tabs.
const MORE = [
  { to: '/profile', label: 'Profile', signedIn: true },
  { to: '/settings', label: 'Settings', signedIn: true },
  { to: '/account', label: 'Account', signedIn: true },
  { to: '/companies', label: 'Companies', signedIn: false },
  { to: '/skills', label: 'Skills', signedIn: false },
  { to: '/insights', label: 'Insights', signedIn: false },
  { to: '/analytics', label: 'Job market', signedIn: false },
  ...(HOSTED ? [{ to: '/help/getting-started', label: 'Help', signedIn: false }, { to: '/blog', label: 'Blog', signedIn: false }, { to: '/extension', label: 'Extension', signedIn: false }, { to: '/report', label: 'Report a problem', signedIn: false }] : []),
];

const tab = 'relative flex h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium min-[400px]:text-xs';

/** Phone and tablet navigation. Replaces the header nav under 1024px, where the header has no room for it. At most five tabs; the rest sit under More. */
export function BottomTabs() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const { session } = useAuth();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setMoreOpen(false), [pathname]);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        moreRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  const tabs = session ? TABS : SIGNED_OUT_TABS;
  const moreActive = session && MORE.some((m) => pathname === m.to || pathname.startsWith(`${m.to}/`));
  const items = MORE.filter((m) => session || !m.signedIn);
  return (
    <>
      {moreOpen && <button type="button" aria-label="Close menu" tabIndex={-1} className="fixed inset-0 z-30 cursor-default bg-foreground/20 lg:hidden" onClick={() => setMoreOpen(false)} />}
      <nav aria-label="Primary" className="lg:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        {moreOpen && (
          <ul id="more-menu" className="absolute inset-x-2 bottom-full mb-2 rounded-md border border-border bg-popover p-1 shadow-lg">
            {items.map((m) => (
              <li key={m.to}>
                <Link to={m.to} className="flex h-11 items-center rounded-xs px-3 text-sm text-foreground hover:bg-muted">{m.label}</Link>
              </li>
            ))}
          </ul>
        )}
        <ul className={cn('grid', session ? 'grid-cols-5' : 'grid-cols-3')}>
          {tabs.map((t) => (
            <li key={t.to}>
              <NavLink to={t.to} className={({ isActive }) => cn(tab, isActive ? 'text-primary-text' : 'text-muted-foreground')}>
                <t.icon className="size-5" aria-hidden="true" />
                {t.label}
                {t.to === '/pipeline' && dueCount > 0 && (
                  <span className="absolute top-2 right-[calc(50%-20px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-medium text-primary-foreground" aria-hidden="true">
                    {dueCount}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
          {session && (
            <li>
              <button
                ref={moreRef}
                type="button"
                aria-expanded={moreOpen}
                aria-controls="more-menu"
                onClick={() => setMoreOpen((o) => !o)}
                className={cn(tab, 'cursor-pointer', moreActive || moreOpen ? 'text-primary-text' : 'text-muted-foreground')}
              >
                <Ellipsis className="size-5" aria-hidden="true" />
                More
              </button>
            </li>
          )}
        </ul>
      </nav>
    </>
  );
}
