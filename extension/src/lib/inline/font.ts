/** Google Sans for the on-page UI. @font-face is ignored inside shadow roots, so it goes in the page head once, under a private family name. */
export const FONT = "'CareerAgent Sans'";
export function loadFont() {
  if (document.getElementById('careeragent-font')) return;
  const s = document.createElement('style');
  s.id = 'careeragent-font';
  s.textContent = `@font-face{font-family:'CareerAgent Sans';font-weight:100 900;font-display:swap;src:url(${chrome.runtime.getURL('fonts/google-sans.woff2')}) format('woff2');}`;
  document.head.appendChild(s);
}
