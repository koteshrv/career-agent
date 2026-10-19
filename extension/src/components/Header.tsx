import React from 'react';
import { ExternalLink } from 'lucide-react';
import { Logo } from './Logo';
import { IconButton } from './ui';
import { openPlatformUrl } from '../lib/api';
import { Connection } from '../types';
import { isConnected } from '../lib/backend';

export const Header: React.FC<{ connection: Connection; ownKey?: boolean; onOpenSettings: () => void }> = ({ connection, ownKey = false, onOpenSettings }) => {
  const signedIn = isConnected(connection);
  const hasKey = signedIn || ownKey;
  const label = ownKey ? 'Your key' : signedIn ? 'CareerAgent' : 'Sign in';
  return (
    <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center justify-between border-b border-border bg-background px-3.5">
      <Logo />
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onOpenSettings}
          title={ownKey ? 'AI runs on your own Gemini key, straight from this browser' : signedIn ? `Signed in${connection.email ? ` as ${connection.email}` : ''}` : 'Sign in to CareerAgent, or add your own Gemini key, to use AI field mapping and draft answers'}
          className={`inline-flex h-7 max-w-[150px] items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium cursor-pointer ${hasKey ? 'border-border bg-card text-foreground hover:bg-muted' : 'border-transparent bg-accent text-accent-foreground'}`}
        >
          <span aria-hidden="true" className={`size-1.5 rounded-full ${hasKey ? 'bg-status-interviewing' : 'bg-primary'}`} />
          <span className="truncate">{label}</span>
        </button>
        <IconButton label="Open the dashboard" onClick={() => openPlatformUrl('/')}>
          <ExternalLink />
        </IconButton>
      </div>
    </header>
  );
};
