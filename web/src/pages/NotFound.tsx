import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';

/** Unknown URL. SEOUpdater already marks it noindex; public/404.html gives crawlers the real 404 status where Pages allows. */
export function NotFound() {
  return (
    <Page width="narrow">
      <EmptyState
        icon={<Compass />}
        title="Page not found"
        body="That address does not lead anywhere. The link may be old, or mistyped."
        action={
          <>
            <Button asChild variant="primary"><Link to="/jobs">Browse jobs</Link></Button>
            <Button asChild variant="secondary"><Link to="/">Home</Link></Button>
          </>
        }
      />
    </Page>
  );
}
