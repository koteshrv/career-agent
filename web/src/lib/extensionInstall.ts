/** The extension is a Chrome Web Store build: only desktop Chromium browsers can install it. */
export function canInstallExtension(userAgent: string): boolean {
  return /Chrome\/\d/.test(userAgent) && !/Android|Mobi|iPhone|iPad|iPod|Tablet|Firefox|SamsungBrowser/i.test(userAgent);
}

export const INSTALL_DISMISSED_KEY = 'careeragent_ext_pill_dismissed';
