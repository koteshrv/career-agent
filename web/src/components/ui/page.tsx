import * as React from 'react';
import { cn } from '../../lib/utils';
import { SiteFooter } from '../SiteFooter';

interface PageProps {
  /** narrow: forms, settings and legal (800px). wide: lists and grids (1360px). full: the Pipeline board and the landing page, edge to edge. */
  width?: 'narrow' | 'wide' | 'full';
  className?: string;
  /** Slim site footer (About, privacy, source) at the bottom of the page. Off for full-height workspaces. */
  footer?: boolean;
  /** The page has its own fixed bar at the bottom (Profile's save bar): keep the footer clear of it. */
  bottomBar?: boolean;
  children: React.ReactNode;
}

const measure = (width: 'narrow' | 'wide' | 'full') => (width === 'narrow' ? 'max-w-[800px]' : width === 'wide' ? 'max-w-[1360px]' : '');

/**
 * Scrollable page body with one of three content measures. The footer sits
 * outside the content measure, at the header's width, and is pushed to the
 * bottom of the viewport on short pages, so it looks the same on every page.
 */
export function Page({ width = 'narrow', className, footer = true, bottomBar = false, children }: PageProps) {
  // `relative`: an absolutely positioned descendant (every sr-only input, caption and label) is otherwise placed against
  // the document, at its offset deep inside this scroller, and the document grows a second scrollbar.
  if (!footer) {
    return (
      <div className="relative flex-1 min-h-0 overflow-y-auto">
        <div className={cn('mx-auto w-full px-4 sm:px-8 py-8 pb-6 md:pb-12', measure(width), className)}>{children}</div>
      </div>
    );
  }
  return (
    <div className="relative flex-1 min-h-0 overflow-y-auto">
      <div className="flex min-h-full flex-col">
        <div className={cn('mx-auto w-full flex-1 px-4 sm:px-8 pt-8 pb-12', measure(width), className)}>{children}</div>
        {/* Clearance below the footer: the tab bar (3.5rem + safe area) below lg, plus the page's own fixed bar if it has one. */}
        <div className={cn(bottomBar ? 'pb-[calc(7rem+env(safe-area-inset-bottom))] lg:pb-14' : 'pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0')}>
          <SiteFooter />
        </div>
      </div>
    </div>
  );
}

interface PageHeaderProps {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** Secondary navigation rendered under the title (tabs). */
  tabs?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, tabs, className }: PageHeaderProps) {
  return (
    <header className={cn('mb-6', className)}>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">{title}</h1>
          {description && <p className="mt-1 text-base text-muted-foreground max-w-prose">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {tabs && <div className="mt-4">{tabs}</div>}
    </header>
  );
}

/** A titled group of fields or content. Space and a title, not a box, unless `panel`. */
export function Section({ title, description, children, panel, actions, id }: { title: string; description?: React.ReactNode; children: React.ReactNode; panel?: boolean; actions?: React.ReactNode; id?: string }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className={cn('mb-10', panel && 'rounded-md border border-border bg-card p-6')}>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h2 id={id ? `${id}-title` : undefined} className="text-lg font-semibold text-foreground">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground max-w-prose">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
