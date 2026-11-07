import { defineConfig } from 'wxt';
import pkg from './package.json';

// The CareerAgent API: AI when signed in, and opt-in anonymous stats.
const API_HOST = 'https://api.careeragent.fyi';
const DESCRIPTION = 'Fill job applications in one click on Greenhouse, Lever, Ashby and Workday. AI drafts the tricky answers. Save and track every job.';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ browser, mode }) => ({
    name: 'CareerAgent – Job Application Autofill & Tracker',
    // Store copy: what it does, no more. Chrome caps this at 132 characters (tests/connect.test.ts checks).
    description: DESCRIPTION,
    // The Web Store listing links its privacy policy field to PRIVACY_URL (src/lib/api.ts) as well.
    homepage_url: 'https://careeragent.fyi',
    version: pkg.version,
    // Public half of the signing key (private half lives outside the repo). It pins the extension id to
    // plkniphjimejobodnkckdjndalimcicp for every unpacked install and for the Web Store listing, so the dashboard can
    // address the extension without per-machine setup.
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA8l46eeN5/i8eCSTB+lmI0e6ra1rjjOEXqd0ItoELDGaYkwi8SEw2ljZYaL9jGJd0piVHnhrJ2KsXw6Dl4eYrZCoUHmhBuudF6LHM+5MmXWTEsYxxNZIfXbQ2OhbFlpe601bM0flVWdFhGopCTnwETu4QOHpZSuFZR3wrm/kM41ZaiU1nvSsBcI5xa5nc8eSai64SlmytNM269sTUnrp6uv8clvSOyhcVLj2k4k0xmjcFglk37hiw+Fnkyea31O05Ja+0Mqj5YTvkgQ7dYP3rJYlU2KXCGsAx3fts2mT4TWjpfb7ofXo2axe43dwl2cXizyMZ0Jk0+tK8eiY986V4dQIDAQAB',
    // Each permission and match, and the feature that needs it, is listed in store/LISTING.md.
    // activeTab + scripting: on-demand injection of the autofill script into the tab the user clicked the toolbar
    // button or pressed Alt+Shift+F on (any other ATS: Keka, Darwinbox, Zoho Recruit, ...); also the active tab's
    // URL/title in the side panel, so no `tabs`.
    // unlimitedStorage: stored resume PDFs can pass chrome.storage.local's 10 MB default.
    // sidePanel: the toolbar button opens the assistant in Chrome's side panel (no install warning).
    permissions: ['storage', 'activeTab', 'scripting', 'unlimitedStorage', 'sidePanel'],
    host_permissions: [
      '*://*.greenhouse.io/*',
      '*://*.lever.co/*',
      '*://*.ashbyhq.com/*',
      '*://*.myworkdayjobs.com/*',
      `${API_HOST}/*`,
      'https://*/*',
      'http://*/*',
    ],
    // LinkedIn job pages and Naukri job listings come from the Queue content script's matches, nothing wider.
    // The side panel must read the open tab (its URL, the posting, an embedded application form) on any careers page, and the browser hides all of that without host access. Granted at install, so there is no prompt later.
    // The save buttons' font (Google Sans, OFL) is served from the extension to the job boards they show on.
    web_accessible_resources: [{ resources: ['fonts/google-sans.woff2'], matches: ['https://www.linkedin.com/*', 'https://www.naukri.com/*'] }],
    commands: {
      autofill: {
        suggested_key: { default: 'Alt+Shift+F' },
        description: 'Autofill the application form on this page',
      },
    },
    icons: {
      16: 'icon-16.png',
      48: 'icon-48.png',
      128: 'icon-128.png',
    },
    action: {
      default_title: 'CareerAgent Assistant',
      default_icon: {
        16: 'icon-16.png',
        48: 'icon-48.png',
        128: 'icon-128.png',
      },
    },
    // Only the dashboard may message the extension (chrome.runtime.sendMessage(extensionId, ...)).
    ...(browser === 'chrome'
      ? {
          externally_connectable: {
            // Exact origins only, no wildcard subdomains; src/lib/bridge.ts re-checks them.
            matches: [
              'https://careeragent.fyi/*',
              'https://jobs.careeragent.fyi/*',
              ...(mode === 'development' ? ['http://localhost/*'] : []),
            ],
          },
        }
      : {}),
    // Extension pages and the worker talk to the API host only. Dev adds WXT's HMR origin.
    content_security_policy: {
      extension_pages: [
        `script-src 'self'${mode === 'development' ? ' http://localhost:3000' : ''}`,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        `connect-src 'self' ${API_HOST}${mode === 'development' ? ' ws://localhost:3000' : ''}`,
      ].join('; '),
    },
    browser_specific_settings: {
      gecko: {
        id: 'extension@careeragent.fyi',
        strict_min_version: '109.0',
      },
    },
  }),
});
