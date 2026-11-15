# Analytics and SEO

## What is installed

- **Cloudflare Web Analytics** (cookie-free, no personal identifiers, no consent banner). Two ways to turn it on; use one:
  1. Dashboard auto-inject (no code): Cloudflare dashboard, Workers & Pages, the careeragent project, **Metrics, Web Analytics, Enable**. Cloudflare then injects the beacon into every Pages response.
  2. Explicit beacon: create a Web Analytics site for `careeragent.fyi` (Analytics & Logs, Web Analytics, Add a site), copy its token, and set the Pages **build** variable `VITE_CF_ANALYTICS_TOKEN`. The build adds `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=...>` to `index.html` (vite.config.ts, plugin `optional-head-tags`). Unset means nothing is added; dev builds never add it. It loads on every route including signed-in ones (the shell is one HTML file); it records only aggregate page views.
- `public/_headers` CSP already allows `static.cloudflareinsights.com` (script) and `cloudflareinsights.com` (connect).
- Privacy page (Cookies and Processors sections) says: aggregate, cookie-free page-view statistics without personal identifiers.
- No Google Analytics, no trackers, no analytics cookies.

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

## Search Console and Bing

Optional build variable `VITE_GSC_TOKEN` adds `<meta name="google-site-verification" content="...">` to the shell. Either that or DNS works.

- **Google Search Console** (search.google.com/search-console): add a *Domain* property `careeragent.fyi` and verify with the DNS TXT record Google shows (add it in Cloudflare DNS, TXT, name `@`). Or add a URL-prefix property `https://careeragent.fyi/`, copy the content value of the HTML tag, set `VITE_GSC_TOKEN`, redeploy, click Verify.
- **Bing Webmaster Tools** (bing.com/webmasters): either "Import from Google Search Console" after Google is verified, or add the site and verify with the CNAME/TXT record it shows.
- Submit these sitemap URLs in both: `https://api.careeragent.fyi/sitemap.xml` (index served by the API: job shards, fresh jobs; no Pages Function). `https://careeragent.fyi/sitemap-static.xml` (the web pages, a static file) is listed in robots.txt too. robots.txt carries the `Sitemap:` line.
- Tokens come from the owner's accounts; none are stored in the repo.

## What the audit found and changed

- `/` was marked `noindex` by the client router (the canonical allow-list lacked the home page). Fixed in `src/lib/canonical.ts`, with `/extension` (it is in the sitemap) also allowed. Test in `scripts/canonical.test.ts`.
- `/pricing` was missing from `public/sitemap-static.xml`; added.
- `/r/*`, `/verify`, `/signin` and signed-in pages stay `noindex` (no canonical means noindex).
- Already in place: unique titles under 60 characters and descriptions under 160 (`src/lib/routeMeta.ts`), canonicals, og/twitter tags with `social-preview-v3.png`, Organization, WebSite with SearchAction (`/jobs?q=`) and WebApplication JSON-LD in `index.html`, JobPosting on job pages (`allowJobPostingLd`), real 404 via `public/404.html` plus the `_redirects` route list.

## Not changed, worth doing

- The shell has no JS-free content for client-only pages (`/pricing`, `/about`, `/status`): Google renders JS, other crawlers see the `<noscript>` block. Prerendering them like `/privacy` is the fix.
- Preload the Latin Google Sans woff2 (hashed filename, needs a small Vite plugin) and check LCP on the landing page with a real trace; landing and `/jobs` belong to other branches.
- `/jobs` filter buttons: `aria-label` ("Country") does not contain the visible text ("Anywhere"): Lighthouse label-content-name-mismatch.
- Static sitemap entries carry no `lastmod` (only generated pages do); hand-written dates go stale.
- Lighthouse's llms.txt check fails although `public/llms.txt` starts with an H1; unclear why.

## Weekly checklist

1. Search Console, Pages: indexed vs not indexed count; new "Crawled, not indexed" or "Excluded by noindex" on pages that should be indexed.
2. Sitemaps: submitted vs discovered URLs, last read date.
3. Performance: Core Web Vitals report (mobile), any "Poor" groups.
4. Queries: top queries and clicks for `/jobs`, `/jobs/<skill>/<city>`, company pages.
5. Enhancements: JobPosting and FAQ rich result errors.
6. Cloudflare Web Analytics: top pages, referrers, countries, Core Web Vitals.
7. Bing Webmaster: crawl errors, index count.
