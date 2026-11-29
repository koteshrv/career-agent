# CareerAgent architecture

Five repositories, one product. This page is the map; each repository's README covers its own setup.

| Repository | What it is | Runs where |
|---|---|---|
| `career-agent-web` (this) | The dashboard: Jobs, For you, Pipeline, Drafts, Profile, Settings | Browser, static site at careeragent.fyi (hosted) or behind nginx (self-hosted) |
| `career-agent-extension` | Chrome extension (WXT, Manifest V3): autofill, tracking | Browser |
| [`career-agent-api`](https://github.com/koteshrv/career-agent/tree/main/api) | The job index and account API | api.careeragent.fyi, or your own machine |
| [`career-agent-seeder`](https://github.com/koteshrv/career-agent/tree/main/seeder) | Crawler: postings pulled from Greenhouse, Lever, Ashby, Workday and other boards | The hosted service, or your own machine |
| [`career-agent`](https://github.com/koteshrv/career-agent) | Front door: docker compose for self-hosting | Your own machine |

Design rule: personal data lives in the user's account (career-agent-api `src/saas/sync.ts`), so every device shows the same: the full profile with search defaults and pins, the pipeline, match scores, drafts and saved answers. Free text is encrypted at rest. Browsing and searching jobs needs no account. The dashboard keeps only display preferences in `localStorage`; the extension still keeps its own copy in `chrome.storage.local` until its next version reads the account.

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
- Postings come from the API: through the Vite dev server's proxy in development, straight from `https://api.careeragent.fyi` (CORS) in production. The first job request runs a Cloudflare Turnstile check (`src/components/BotCheck.tsx`) and trades its token for a short-lived JWT at `POST /v1/auth/session`; every page stays public.

### Bridge actions (`src/lib/extensionBridge.ts` ↔ extension `src/lib/bridge.ts`)

| Action | Purpose |
|---|---|
| `ping`, `get_state` | Reachability; profile + pipeline snapshot for hydration |
| `save_profile`, `upsert_application`, `delete_application` | Per-record pushes to the extension's copy; the account is canonical |
| `export_data` | Read once per account per browser, to upload the extension's saved answers |
| `parse_resume`, `parse_resume_for_filters` | Resume PDF → profile and search defaults (`intake`-style extraction) |
| `list_resumes`, `add_resume`, `get_resume`, `delete_resume`, `set_upload_resume`, `save_resume`, `get_resume_meta` | Several stored resumes; one PDF flagged for form uploads; `.tex/.md/.txt` as drafting bases |
| `evaluate_jobs` | Triage up to 15 postings per call: score, verdict, reason, matches, gaps |

Every AI-backed action returns `meta` with provider, model, duration and the exact system prompt, which the dashboard writes to Settings → AI activity.

## Sync model

`src/lib/profileStorage.ts` is the account store. On sign-in it loads `GET /v1/profile/details` (profile, search defaults, pins), `GET /v1/pipeline`, `GET /v1/scores` and `GET /v1/drafts` into memory; pages read it synchronously and re-read on `careeragent_sync` (profile, defaults, pipeline) or their own events (scores, drafts, pins). Writes go straight to the account (profile changes debounced into one `PUT`, drafts debounced while editing); on tab focus `refreshAccount()` picks up another device's changes. Signed out, everything reads empty and the personal pages ask to sign in (`src/components/auth/RequireAccount.tsx`).

The one-time upload: the first sign-in in a browser that still has the old keys below sends them to `POST /v1/account/import` (the account wins on every conflict) and deletes them.

The extension: `hydrateFromExtension()` (after load, and on focus) gives the extension the account's copy, except what the extension saved or changed since this browser last synced (`careeragent_extension_synced_at:<user>`), which goes into the account; an entry the account no longer has and the extension has not touched since was deleted elsewhere, so it is deleted from the extension too.

## Dashboard storage keys

| Key | Holds |
|---|---|
| `careeragent_candidate_profile`, `careeragent_tracked_applications`, `careeragent_deleted_application_ids`, `careeragent_global_filters`, `careeragent_evaluations`, `careeragent_foryou_pins`, `careeragent_drafts` | Old personal copies, read once by the upload, then deleted |
| `careeragent_extension_synced_at:<user>`, `careeragent_answers_uploaded:<user>` | Sync bookkeeping (timestamps and a flag) |
| `careeragent_api_logs` (session) | AI activity log |
| `careeragent-theme`, `careeragent-palette`, `careeragent_extension_id`, `careeragent_api_url`, `careeragent_onboarded`, `careeragent_telemetry` | Preferences |

Extension keys: `careeragent_profile`, `careeragent_applications`, `careeragent_resumes` (+ `careeragent_resume` mirror of the upload PDF), `careeragent_settings`, `careeragent_answers`, `careeragent_theme`, `careeragent_synced_profile`.

## Jobs and For you

- **Jobs** (`/jobs`) is the raw feed with the user's own search, country, workplace and recency filters.
- **For you** (`/matches`) runs the same feed with the profile's search defaults as the query and excluded terms filtered out client-side (the API has no negation), merged with hand-pinned postings. It shows nothing until search defaults exist.
- **Evaluate** sends postings ten at a time to `evaluate_jobs`, fetching full descriptions by id where the list only carries a summary. Results persist and sort the list; the reading pane shows the verdict card. The status line reports scored, skipped and failed counts honestly.

## Drafting pipeline

- Cover letters and cold emails: `POST /v1/ai/draft` with the posting and the profile (0.5 credit).
- Tailored resume: `POST /v1/ai/tailor` with the posting and the profile returns structured JSON (summary, skills, experience bullets; name, contact and education copied from the profile). The API drops any employer, title, school, date, skill or number the profile does not contain and lists what it dropped. The Drafts page edits the summary, skills and bullets (`src/components/ResumeEditor.tsx`), previews it as HTML, diffs it against the profile facts (`src/lib/resumeDiff.ts`), and `POST /v1/resume/render` typesets the PDF with Typst on the server (free, rate-limited). The PDF can be saved to the account (`/v1/documents`, kind `tailored_resume`) or handed to the extension for form uploads (`save_resume`). An API without these routes answers 404, and the page says tailoring or PDF download is coming soon; "From my profile" still builds the resume without AI.
- Drafts persist per posting in the account (`PUT /v1/drafts`, the latest 24); a rendered PDF stays in the tab and is rendered again on demand.

## Security notes

- Posting text is untrusted. Prompts quote it as data, the override header forbids tool use, and the dashboard renders descriptions through react-markdown without raw HTML.
- The dashboard's CSP (`public/_headers`) allows scripts from self, Turnstile, the payment checkout script and the optional analytics beacon, fonts self-hosted, and `blob:` frames for the PDF preview.
- No secrets ship in either repository; keys are typed into the extension and stay in `chrome.storage.local`.

## Verification used during development

Headless Playwright scripts seed `localStorage` and screenshot every route in light and dark; a shim serves the built popup with a fake `chrome` API. Extension unit tests (`npm test`) cover the bridge, sanitisers and autofill.
