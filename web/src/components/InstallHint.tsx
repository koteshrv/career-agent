import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { dismissInstallHint, installHintDismissed, iosNotInstalled, promptInstall, useInstallPrompt } from '../lib/install';

/** One dismissible line under the Jobs and For you feeds on phones: install on Android, Share › Add to Home Screen on iOS. */
export function InstallHint() {
  const { pathname } = useLocation();
  const prompt = useInstallPrompt();
  const [hidden, setHidden] = useState(installHintDismissed);
  const ios = iosNotInstalled();
  if (hidden || !(prompt || ios) || !/^\/(jobs|matches)(\/|$)/.test(pathname)) return null;
  const dismiss = () => { dismissInstallHint(); setHidden(true); };
  return (
    <div className="sm:hidden shrink-0 flex items-center gap-2 border-t border-border bg-card px-4 py-2 text-sm">
      {prompt ? (
        <Button size="sm" variant="primary" className="flex-1" onClick={() => void promptInstall()}>Add CareerAgent to your home screen</Button>
      ) : (
        <span className="flex-1 text-muted-foreground">
          Install: tap <span className="text-foreground">Share</span>, then <span className="text-foreground">Add to Home Screen</span>. Match alerts on iPhone work only from there.
        </span>
      )}
      <button type="button" onClick={dismiss} aria-label="Dismiss" className="relative hit -mr-1 p-1 text-muted-foreground hover:text-foreground">
        <X className="size-4" />
      </button>
    </div>
  );
}
