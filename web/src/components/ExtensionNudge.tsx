import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canInstallExtension } from '../lib/extensionInstall';
import { useExtensionStatus } from '../lib/useExtensionStatus';

const KEY = 'careeragent_ext_nudge_dismissed';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

/** One-time, dismissible card on Pipeline and Jobs for a signed-in desktop Chrome user without the extension. */
export function ExtensionNudge() {
  const { pathname } = useLocation();
  const { session } = useAuth();
  const installed = useExtensionStatus();
  const [hidden, setHidden] = useState(read);
  if (hidden || !session || installed !== false || !canInstallExtension(navigator.userAgent) || !/^\/(pipeline|jobs|matches)(\/|$)/.test(pathname)) return null;
  const dismiss = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode: hidden for this visit only */ } setHidden(true); };
  return (
    <div role="note" className="shrink-0 flex items-center gap-3 border-t border-border bg-card px-4 py-2 text-sm">
      <span className="flex-1 text-muted-foreground">Autofill applications and track what you apply to with the Chrome extension. <Link to="/extension" className="text-foreground underline underline-offset-4">See how it works</Link></span>
      <button type="button" onClick={dismiss} aria-label="Dismiss" className="relative hit -mr-1 p-1 text-muted-foreground hover:text-foreground"><X className="size-4" /></button>
    </div>
  );
}
