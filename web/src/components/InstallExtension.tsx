import { ExternalLink } from 'lucide-react';
import { Button, type ButtonProps } from './ui/button';
import { useExtensionInstallUrl } from '../lib/saas/hooks';

/** "Get the extension" to the Chrome Web Store listing (GET /v1/config), or a note while it is not published yet. */
export function InstallExtension({ variant = 'link' }: { variant?: ButtonProps['variant'] }) {
  const url = useExtensionInstallUrl();
  if (!url) return <span className="text-sm text-muted-foreground">Coming soon to the Chrome Web Store</span>;
  return (
    <Button asChild variant={variant}>
      <a href={url} target="_blank" rel="noreferrer">
        Get the extension
        <ExternalLink />
      </a>
    </Button>
  );
}
