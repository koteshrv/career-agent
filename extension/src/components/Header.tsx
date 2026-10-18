import React from 'react';
import { ExternalLink } from 'lucide-react';
import { Logo } from './Logo';
import { IconButton } from './ui';
import { openPlatformUrl } from '../lib/api';
import { Connection } from '../types';

export const Header: React.FC<{ connection: Connection; onOpenSettings: () => void }> = ({ connection, onOpenSettings }) => {
  const hasKey = connection.mode === 'hosted' ? !!connection.email : connection.mode === 'selfhost' && !!connection.token;
  const model = connection.mode === 'hosted' ? 'CareerAgent' : connection.baseUrl ? new URL(connection.baseUrl).host : '';
  return (
    <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center justify-between border-b border-border bg-background px-3.5">
      <Logo />
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onOpenSettings}
          title={hasKey ? `Connected to ${model}` : 'Connect CareerAgent to draft answers and send jobs'}
          className={`inline-flex h-7 max-w-[150px] items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium cursor-pointer ${hasKey ? 'border-border bg-card text-foreground hover:bg-muted' : 'border-transparent bg-accent text-accent-foreground'}`}
        >
          <span aria-hidden="true" className={`size-1.5 rounded-full ${hasKey ? 'bg-status-interviewing' : 'bg-primary'}`} />
          <span className="truncate">{hasKey ? model : 'Connect'}</span>
        </button>
        <IconButton label="Open the dashboard" onClick={() => openPlatformUrl('/')}>
          <ExternalLink />
        </IconButton>
      </div>
    </header>
  );
};
