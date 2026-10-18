import { defineConfig } from 'wxt';
import pkg from './package.json';

// The hosted API: AI when connected to CareerAgent (hosted), and opt-in anonymous stats. No AI vendor is ever called.
const API_HOST = 'https://api.careeragent.fyi';
const DESCRIPTION = 'Autofill Greenhouse, Lever, Ashby and Workday applications, save LinkedIn and Naukri jobs, track it all. Free, no API keys.';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ browser, mode }) => ({
    name: 'CareerAgent - 1-Click ATS Autofill & Tracker',
    // Store copy: what it does, no more. Chrome caps this at 132 characters (tests/connect.test.ts checks).
    description: DESCRIPTION,
    // The Web Store listing links its privacy policy field to PRIVACY_URL (src/lib/api.ts) as well.
    homepage_url: 'https://careeragent.fyi',
    version: pkg.version,
    // Public half of the signing key (private half lives outside the repo). It pins the extension id to
    // plkniphjimejobodnkckdjndalimcicp for every unpacked install and for the Web Store listing, so the dashboard can
    // address the extension without per-machine setup.
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA8l46eeN5/i8eCSTB+lmI0e6ra1rjjOEXqd0ItoELDGaYkwi8SEw2ljZYaL9jGJd0piVHnhrJ2KsXw6Dl4eYrZCoUHmhBuudF6LHM+5MmXWTEsYxxNZIfXbQ2OhbFlpe601bM0flVWdFhGopCTnwETu4QOHpZSuFZR3wrm/kM41ZaiU1nvSsBcI5xa5nc8eSai64SlmytNM269sTUnrp6uv8clvSOyhcVLj2k4k0xmjcFglk37hiw+Fnkyea31O05Ja+0Mqj5YTvkgQ7dYP3rJYlU2KXCGsAx3fts2mT4TWjpfb7ofXo2axe43dwl2cXizyMZ0Jk0+tK8eiY986V4dQIDAQAB',
    // activeTab covers the active tab's URL/title in the popup and on-demand injection, so no `tabs`.
    // offscreen: the LaTeX engine runs in a Web Worker, which a service worker cannot spawn.
    permissions: ['storage', 'activeTab', 'scripting', 'unlimitedStorage', 'offscreen'],
    host_permissions: [
      '*://*.greenhouse.io/*',
      '*://*.lever.co/*',
      '*://*.ashbyhq.com/*',
      '*://*.myworkdayjobs.com/*',
      `${API_HOST}/*`,
    ],
    // A self-hosted CareerAgent lives at an address only the user knows; Settings requests just that origin at login.
    // LinkedIn job pages and Naukri job listings come from the Queue content script's matches, nothing wider.
    optional_host_permissions: ['http://*/*', 'https://*/*'],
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
    // 'wasm-unsafe-eval' is for the pdfTeX engine; connect-src 'self' lets its worker read the bundled TeX Live files.
    // connect-src also allows http(s): because a self-hosted backend can be at any address the user types; which
    // origins are reachable with the user's login is still gated by the per-origin permission granted at login.
    // Dev adds WXT's HMR origin.
    content_security_policy: {
      extension_pages: [
        `script-src 'self' 'wasm-unsafe-eval'${mode === 'development' ? ' http://localhost:3000' : ''}`,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        `connect-src 'self' ${API_HOST} https: http:${mode === 'development' ? ' ws://localhost:3000' : ''}`,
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
