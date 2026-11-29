import { ExternalLink } from 'lucide-react';
import { Button, type ButtonProps } from './ui/button';
import { useExtensionInstallUrl } from '../lib/saas/hooks';

/** "Get the extension": the Chrome Web Store listing. */
export function InstallExtension({ variant = 'link' }: { variant?: ButtonProps['variant'] }) {
  const url = useExtensionInstallUrl();
  return (
    <Button asChild variant={variant} className="max-sm:min-h-10">
      <a href={url} target="_blank" rel="noreferrer">
        Get the extension
        <ExternalLink />
      </a>
    </Button>
  );
}
