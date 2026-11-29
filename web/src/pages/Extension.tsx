import { useEffect } from 'react';
import { EXTENSION_INSTALL_URL } from '../lib/extensionBridge';

/** Old /extension links go straight to the Chrome Web Store listing. */
export function Extension() {
  useEffect(() => { window.location.replace(EXTENSION_INSTALL_URL); }, []);
  return <p className="p-6 text-sm text-muted-foreground">Opening the Chrome Web Store…</p>;
}
