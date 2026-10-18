import { NavLink } from 'react-router-dom';
import { Sparkles, Briefcase, KanbanSquare, PenLine, User, Settings } from 'lucide-react';
import { useStoredApplications } from '../lib/useStoredApplications';
import { groupFollowUps } from '../lib/followups';
import { cn } from '../lib/utils';

const TABS = [
  { to: '/jobs', label: 'Jobs', icon: Briefcase, end: false },
  { to: '/matches', label: 'For you', icon: Sparkles, end: false },
  { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare, end: false },
  { to: '/drafts', label: 'Drafts', icon: PenLine, end: false },
  { to: '/profile', label: 'Profile', icon: User, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

/** Phone and tablet navigation. Replaces the header nav under 1024px, where the header has no room for it. */
export function BottomTabs() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  return (
    <nav aria-label="Primary" className="lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card pb-[env(safe-area-inset-bottom)]">
      <ul className="grid grid-cols-6">
        {TABS.map((t) => (
          <li key={t.to}>
            <NavLink
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                cn('relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium min-[400px]:text-xs', isActive ? 'text-primary-text' : 'text-muted-foreground')
              }
            >
              <t.icon className="size-5" />
              {t.label}
              {t.to === '/pipeline' && dueCount > 0 && (
                <span className="absolute top-2 right-[calc(50%-20px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-medium text-primary-foreground" aria-hidden="true">
                  {dueCount}
                </span>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
