import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canInstallExtension } from '../lib/extensionInstall';
import { useExtensionStatus } from '../lib/useExtensionStatus';

const KEY = 'careeragent_ext_nudge_dismissed';
const SEEN = 'careeragent_ext_nudge_seen'; // this browser session: it floats over the page, so it shows once and steps aside
const read = () => { try { return localStorage.getItem(KEY) === '1' || sessionStorage.getItem(SEEN) === '1'; } catch { return false; } };

/** Dismissible popover, once per browser session and for 15 s, at the top right (under the header's "Autofill applications" button) on Pipeline and Jobs for a signed-in desktop Chrome user without the extension. Not shown on phones, where the button is hidden too. */
export function ExtensionNudge() {
  const { pathname } = useLocation();
  const { session } = useAuth();
  const installed = useExtensionStatus();
  const [hidden, setHidden] = useState(read);
  const show = !hidden && !!session && installed === false && canInstallExtension(navigator.userAgent) && /^\/(pipeline|jobs|matches)(\/|$)/.test(pathname);
  useEffect(() => {
    if (!show) return;
    try { sessionStorage.setItem(SEEN, '1'); } catch { /* private mode */ }
    const t = setTimeout(() => setHidden(true), 15_000); // covers the page's top-right controls, so only briefly
    return () => clearTimeout(t);
  }, [show]);
  if (!show) return null;
  const dismiss = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode: hidden for this visit only */ } setHidden(true); };
  return (
    <div role="note" className="fixed right-4 top-[4.25rem] z-40 hidden w-[min(21rem,calc(100vw-2rem))] items-start gap-2 rounded-md border border-border bg-card p-3.5 text-sm shadow-md sm:flex sm:right-6 xl:right-10">
      <span className="flex-1 text-muted-foreground">Autofill applications and track what you apply to with the Chrome extension. <Link to="/extension" className="text-foreground underline underline-offset-4">See how it works</Link></span>
      <button type="button" onClick={dismiss} aria-label="Dismiss" className="relative hit -mr-1 -mt-1 p-1 text-muted-foreground hover:text-foreground"><X className="size-4" /></button>
    </div>
  );
}
