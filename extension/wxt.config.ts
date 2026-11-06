import { defineConfig } from 'wxt';
import pkg from './package.json';

// The CareerAgent API: AI when signed in, and opt-in anonymous stats.
const API_HOST = 'https://api.careeragent.fyi';
// Bring your own key (Settings): Gemini called from the background worker with the user's key. Google answers the CORS
// preflight for chrome-extension:// origins, so this needs no host permission, only a connect-src entry below.
const GEMINI_HOST = 'https://generativelanguage.googleapis.com';
// Other providers for bring-your-own-key: reached by CORS from the extension pages, so connect-src only, no host permission.
const OTHER_AI_HOSTS = ['https://api.openai.com', 'https://api.anthropic.com', 'https://api.x.ai'];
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
    // URL/title in the popup, so no `tabs`.
    // unlimitedStorage: stored resume PDFs can pass chrome.storage.local's 10 MB default.
    permissions: ['storage', 'activeTab', 'scripting', 'unlimitedStorage'],
    host_permissions: [
      '*://*.greenhouse.io/*',
      '*://*.lever.co/*',
      '*://*.ashbyhq.com/*',
      '*://*.myworkdayjobs.com/*',
      `${API_HOST}/*`,
    ],
    // LinkedIn job pages and Naukri job listings come from the Queue content script's matches, nothing wider.
    // No optional host permissions: every other site is reached through activeTab on the user's click.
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
    // Extension pages and the worker talk to the API host and, on the user's own key, Google. Dev adds WXT's HMR origin.
    content_security_policy: {
      extension_pages: [
        `script-src 'self'${mode === 'development' ? ' http://localhost:3000' : ''}`,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        `connect-src 'self' ${API_HOST} ${GEMINI_HOST} ${OTHER_AI_HOSTS.join(' ')}${mode === 'development' ? ' ws://localhost:3000' : ''}`,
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
