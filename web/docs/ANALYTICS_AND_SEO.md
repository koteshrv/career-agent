# Analytics and SEO

## Page-view statistics

The hosted site can load a cookie-free page-view beacon (no personal identifiers, no consent banner) when `VITE_CF_ANALYTICS_TOKEN` is set at build time; unset, nothing loads. The self-hosted build never loads it. No Google Analytics, no trackers, no analytics cookies.

## First-party product analytics and error tracking

- **Product Events** (`src/lib/track.ts`):
  - Sends batched client events to `POST /v1/events` (`{events: [{name, props?, route?}]}`).
  - Uses `fetch` with `keepalive: true` and credentials, or `navigator.sendBeacon` on unload / visibility hidden.
  - Zero cookies, zero localStorage identifiers, zero third-party scripts.
  - Respects Do Not Track: skipped when `navigator.doNotTrack === '1'`.
  - Allowed client events: `search`, `job_view`, `apply_click`, `job_save`, `resume_build`, `upgrade_view`, `payment_start`.
  - Props values are strictly short primitives (string/number/bool), capped at 1 KB, no PII, no emails, no free text.
- **Client Error Reporting** (`POST /v1/client-errors`):
  - Integrated with `window.onerror`, `unhandledrejection`, React `ErrorBoundary`, and failed API calls (network drops or 5xx responses).
  - Rate-limited to max 5 errors per minute per client, deduplicated by error message.
  - Automatically strips query strings, email addresses, Bearer tokens, JWTs, and long hash tokens from message and stack trace.

## Search engines

Optional build variable `VITE_GSC_TOKEN` adds a `google-site-verification` meta tag to the shell. Sitemaps: the job and company shards are served by the API, the static pages by `public/sitemap-static.xml`; `robots.txt` lists both.

## SEO conventions in the code

- A route is indexable only if `src/lib/canonical.ts` allows it (no canonical means `noindex`); `/r/*`, `/verify`, `/signin` and signed-in pages stay `noindex`. Test: `scripts/canonical.test.ts`.
- Unique titles under 60 characters and descriptions under 160 (`src/lib/routeMeta.ts`); og/twitter tags; Organization, WebSite with SearchAction (`/jobs?q=`) and WebApplication JSON-LD in `index.html`.
- Client-only pages (`/pricing`, `/about`, `/status`) have no JS-free content beyond the `<noscript>` block; prerendering them like `/privacy` is the fix if that matters.
- Static sitemap entries carry no `lastmod` (only generated pages do); hand-written dates go stale.
