import { Component, type ErrorInfo, type ReactNode } from 'react';
import { EmptyState } from './ui/empty-state';
import { Button } from './ui/button';
import { reportClientError } from '../lib/track';

/** A lazy route's chunk is gone (new deploy, or a stale cached page). */
const isChunkError = (e: Error) => /dynamically imported module|importing a module script failed|Loading chunk|Failed to fetch/i.test(`${e.name} ${e.message}`);

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Whatever this page shows must never be indexed as the page's content.
    document.head.querySelector('meta[name="robots"]')?.setAttribute('content', 'noindex');
    reportClientError(error, {
      source: 'ErrorBoundary',
      stack: [error.stack, errorInfo.componentStack].filter(Boolean).join('\n'),
    });
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex-1 flex items-center justify-center p-6">
          <EmptyState
            title={isChunkError(this.state.error) ? 'This page is out of date' : 'Something went wrong'}
            body={isChunkError(this.state.error) ? 'CareerAgent was updated. Reload to continue.' : 'Reload to try again.'}
            action={
              <Button variant="primary" onClick={() => window.location.reload()}>
                Reload
              </Button>
            }
          />
        </div>
      );
    }
    return this.props.children;
  }
}
