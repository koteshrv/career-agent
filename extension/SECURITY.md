# Security policy

## Reporting a vulnerability

Please report it privately, not in a public issue: use GitHub's **Report a vulnerability** (Security tab → Advisories) on this repository, or email the address on the maintainer's GitHub profile. Include the extension version (chrome://extensions), the browser, and steps to reproduce. You will get an answer within a few days; fixes ship in the next release and the advisory credits you unless you ask otherwise.

## What matters most here

- **Keys and tokens.** The CareerAgent sign-in token (`cae_…`), the local-server token (`cas_…`) and the AI provider key live only in `chrome.storage.local`. They must never reach an export, a log, an error shown in the UI, the dashboard bridge, a URL, or any host except their own. A way around that is a vulnerability.
- **The dashboard bridge** (`externally_connectable`): only the exact origins in `wxt.config.ts`; every message is origin-checked, rate-limited and clamped in `src/lib/bridge.ts`.
- **Autofill must never click Submit**, scroll, page or fetch on the user's behalf.
- **Untrusted page text** (job postings, form labels) is sent to AI as fenced data. A page that makes the AI act outside "map labels" or "draft an answer" is a vulnerability.
- **Permissions and CSP.** `connect-src` lists the only hosts extension pages may call (`src/lib/hosts.ts`). A change that widens it needs a stated reason.

## Out of scope

Reports that need a compromised browser profile or a malicious extension already installed with the same privileges, and problems in a provider's or your own server's service itself (report those to them).

## Supported versions

Only the latest release.
