/**
 * Old invite links (`/?ref=<code>`, the retired give-20-get-20 system) now lead into the friend-invite flow: the API maps an old
 * code to its owner's current link, so the visitor lands on /r/<code> like any other invite. See referralLink.ts.
 */
const CODE_RE = /^[0-9a-z]{7,8}$/i;

export function captureRef(): void {
  const code = new URL(window.location.href).searchParams.get('ref');
  if (code !== null && CODE_RE.test(code) && !/^\/(r|invite)\//.test(window.location.pathname)) window.location.replace(`/invite/${code.toLowerCase()}`);
}
