# CareerAgent architecture

Three repositories, one product. This page is the map; each repository's README covers its own setup.

| Repository | What it is | Runs where |
|---|---|---|
| `career-agent-web` (this) | The dashboard: Jobs, For you, Pipeline, Drafts, Profile, Settings | Browser, static site on Cloudflare Pages at careeragent.fyi |
| `career-agent-extension` | Chrome extension (WXT, Manifest V3): autofill, tracking | Browser |
| Job index API (private for now) | Postings pulled from Greenhouse, Lever, Ashby and Workday boards | api.careeragent.fyi |

Design rule: the API holds no user data and has no accounts. Everything about the user lives in their browser, split between the dashboard's `localStorage` and the extension's `chrome.storage.local`. AI calls go from the extension to the provider the user configured with their own key. Nothing is proxied through CareerAgent servers.

## How the pieces talk

```text
careeragent.fyi (React SPA)  ──externally_connectable──▶  extension service worker  ──fetch──▶  AI provider (user's key)
        │                                                        │
        │ /v1 (api.careeragent.fyi, CORS; Vite proxy in dev)     ├── chrome.storage.local (profile, pipeline, resumes, settings)
        ▼                                                        │
   api.careeragent.fyi                                           └── content script on ATS pages (autofill, submit watch)
```

- The dashboard reaches the extension with `chrome.runtime.sendMessage(extensionId, …)`. The manifest's `externally_connectable.matches` limits callers to `careeragent.fyi` and subdomains (dev builds add `http://localhost/*`). The worker re-checks the sender origin against the same list, rate-limits to 30 requests a minute, and deep-clamps every payload (`src/lib/sanitize.ts`).
- The extension id is baked in at build time (`VITE_EXTENSION_ID`) and can be overridden in Settings for an unpacked dev build (`careeragent_extension_id` in `localStorage`).
- Postings come from the API: through the Vite dev server's proxy in development, straight from `https://api.careeragent.fyi` (CORS) in production. The first job request runs Cloudflare Turnstile (`src/components/BotCheck.tsx`) and trades its token for a short-lived JWT at `POST /v1/auth/session`; every page stays public.

### Bridge actions (`src/lib/extensionBridge.ts` ↔ extension `src/lib/bridge.ts`)

| Action | Purpose |
|---|---|
| `ping`, `get_state` | Reachability; profile + pipeline snapshot for hydration |
| `save_profile`, `upsert_application`, `delete_application` | Per-record sync, extension is canonical |
| `parse_resume`, `parse_resume_for_filters` | Resume PDF → profile and search defaults (`intake`-style extraction) |
| `list_resumes`, `add_resume`, `get_resume`, `delete_resume`, `set_upload_resume`, `save_resume`, `get_resume_meta` | Several stored resumes; one PDF flagged for form uploads; `.tex/.md/.txt` as drafting bases |
| `evaluate_jobs` | Triage up to 15 postings per call: score, verdict, reason, matches, gaps |

Every AI-backed action returns `meta` with provider, model, duration and the exact system prompt, which the dashboard writes to Settings → AI activity.

## Sync model

The extension's storage is canonical for the profile and the pipeline. The dashboard keeps a `localStorage` cache, pushes per-record changes as they happen, and on load and on tab focus runs `hydrateFromExtension()`: last-writer-wins on `updatedAt`, with delete tombstones so a deletion on one side is not resurrected by the other. Pages re-read on the `careeragent_sync` event.

## Dashboard storage keys

| Key | Holds |
|---|---|
| `careeragent_candidate_profile` | Profile cache |
| `careeragent_tracked_applications`, `careeragent_deleted_application_ids` | Pipeline cache and tombstones |
| `careeragent_global_filters` | Search defaults: roles, keywords, excludes, location |
| `careeragent_evaluations` | AI triage results by posting id |
| `careeragent_foryou_pins` | Postings pinned to For you by hand |
| `careeragent_drafts` | Last 24 drafts: text, PDF (base64), change list, per posting and kind |
| `careeragent_api_logs` (session) | AI activity log |
| `careeragent-theme`, `careeragent-palette`, `careeragent_extension_id`, `careeragent_api_url`, `careeragent_onboarded`, `careeragent_telemetry` | Preferences |

Extension keys: `careeragent_profile`, `careeragent_applications`, `careeragent_resumes` (+ `careeragent_resume` mirror of the upload PDF), `careeragent_settings`, `careeragent_answers`, `careeragent_theme`, `careeragent_synced_profile`.

## Jobs and For you

- **Jobs** (`/jobs`) is the raw feed with the user's own search, country, workplace and recency filters.
- **For you** (`/matches`) runs the same feed with the profile's search defaults as the query and excluded terms filtered out client-side (the API has no negation), merged with hand-pinned postings. It shows nothing until search defaults exist.
- **Evaluate** sends postings ten at a time to `evaluate_jobs`, fetching full descriptions by id where the list only carries a summary. Results persist and sort the list; the reading pane shows the verdict card. The status line reports scored, skipped and failed counts honestly.

## Drafting pipeline

- Cover letters and cold emails: `POST /v1/ai/draft` with the posting and the profile (1 credit).
- Tailored resume: `POST /v1/ai/tailor` with the posting and the profile returns structured JSON (summary, skills, experience bullets; name, contact and education copied from the profile). The API drops any employer, title, school, date, skill or number the profile does not contain and lists what it dropped. The Drafts page edits the summary, skills and bullets (`src/components/ResumeEditor.tsx`), previews it as HTML, diffs it against the profile facts (`src/lib/resumeDiff.ts`), and `POST /v1/resume/render` typesets the PDF with Typst on the server (free, rate-limited). The PDF can be saved to the account (`/v1/documents`, kind `tailored_resume`) or handed to the extension for form uploads (`save_resume`). An API without these routes answers 404, and the page says tailoring or PDF download is coming soon; "From my profile" still builds the resume without AI.
- Drafts persist per posting in `careeragent_drafts`.

## Security notes

- Posting text is untrusted. Prompts quote it as data, the override header forbids tool use, and the dashboard renders descriptions through react-markdown without raw HTML.
- The dashboard's CSP (`public/_headers`) allows scripts from self, Turnstile, Razorpay Checkout and the Cloudflare Insights beacon, fonts self-hosted, and `blob:` frames for the PDF preview.
- No secrets ship in either repository; keys are typed into the extension and stay in `chrome.storage.local`.

## Verification used during development

Headless Playwright scripts seed `localStorage` and screenshot every route in light and dark; a shim serves the built popup with a fake `chrome` API. Extension unit tests (`npm test`) cover the bridge, sanitisers and autofill.
