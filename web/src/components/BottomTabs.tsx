import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Briefcase, KanbanSquare, Building2, LogIn, ChartBar } from 'lucide-react';
import { useStoredApplications } from '../lib/useStoredApplications';
import { groupFollowUps } from '../lib/followups';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';

const TABS = [
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare },
  { to: '/analytics', label: 'Market', icon: ChartBar },
] as const;
// Signed out there is no Pipeline to show: the bar is the public pages and Sign in. Profile, Settings and the rest are in the avatar menu and the footer.
const SIGNED_OUT_TABS = [
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/signin', label: 'Sign in', icon: LogIn },
] as const;

const tab = 'relative flex h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium min-[400px]:text-xs';

/** Phone and tablet navigation, under 1024px where the header has no room for it. It slides away while the list scrolls down and returns on scroll up. */
export function BottomTabs() {
  const [apps] = useStoredApplications();
  const dueCount = groupFollowUps(apps).actionable;
  const { session } = useAuth();
  const [hidden, setHidden] = useState(false);
  const last = useRef(new WeakMap<EventTarget, number>());
  useEffect(() => {
    // Scroll does not bubble, so listen in the capture phase: the job list and the reading pane scroll inside their own boxes.
    const onScroll = (e: Event) => {
      const el = (e.target === document ? document.scrollingElement : e.target) as HTMLElement | null;
      if (!el || el.scrollTop === undefined) return;
      const prev = last.current.get(el) ?? el.scrollTop, d = el.scrollTop - prev;
      if (Math.abs(d) < 12) return;
      last.current.set(el, el.scrollTop);
      setHidden(d > 0 && el.scrollTop > 80);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);
  const tabs = session ? TABS : SIGNED_OUT_TABS;
  return (
    <nav aria-label="Primary" className={cn('lg:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] transition-transform duration-200 motion-reduce:transition-none', hidden && 'translate-y-full')}>
      <ul className={cn('grid', tabs.length === 4 ? 'grid-cols-4' : 'grid-cols-3')}>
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
      </ul>
    </nav>
  );
}
