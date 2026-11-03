import * as React from 'react';
import { cn } from '../../lib/utils';
import { SiteFooter } from '../SiteFooter';

interface PageProps {
  /** narrow: forms, settings and legal (800px, centred in the frame). wide: lists and grids (1360px). full: the landing page and the Pipeline board, to the header's 1920px. */
  width?: 'narrow' | 'wide' | 'full';
  className?: string;
  /** Slim site footer (About, privacy, source) at the bottom of the page. Off for full-height workspaces. */
  footer?: boolean;
  /** The page has its own fixed bar at the bottom (Profile's save bar): keep the footer clear of it. */
  bottomBar?: boolean;
  children: React.ReactNode;
}

const measure = { narrow: 'mx-auto max-w-[800px]', wide: 'max-w-[1360px]', full: '' } as const;

/**
 * Scrollable page body. Every page sits in the header's frame (1920px, centred, px-4 sm:px-8). Wide and full pages
 * start under the logo and `width` caps how far they run to the right; a narrow column is centred in the frame. The footer uses the same frame
 * and is pushed to the bottom of the viewport on short pages.
 */
export function Page({ width = 'narrow', className, footer = true, bottomBar = false, children }: PageProps) {
  // `relative`: an absolutely positioned descendant (every sr-only input, caption and label) is otherwise placed against
  // the document, at its offset deep inside this scroller, and the document grows a second scrollbar.
  return (
    <div className="relative flex-1 min-h-0 overflow-y-auto">
      <div className="flex min-h-full flex-col">
        <div className="mx-auto flex w-full max-w-[1920px] flex-1 flex-col px-4 sm:px-8">
          <div className={cn('w-full flex-1', footer ? 'pt-8 pb-12' : 'py-8 pb-6 md:pb-12', measure[width], className)}>{children}</div>
        </div>
        {/* Clearance below the footer: the tab bar (3.5rem + safe area) below lg, plus the page's own fixed bar if it has one. */}
        {footer && (
          <div className={cn(bottomBar ? 'pb-[calc(7rem+env(safe-area-inset-bottom))] lg:pb-14' : 'pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0')}>
            <SiteFooter />
          </div>
        )}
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
      <div className="flex flex-col items-start gap-2 mb-4 sm:flex-row sm:justify-between sm:gap-3">
        <div className="min-w-0 sm:flex-1">
          <h2 id={id ? `${id}-title` : undefined} className="text-lg font-semibold text-foreground">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground max-w-prose">{description}</p>}
        </div>
        {actions && <div className="shrink-0">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
