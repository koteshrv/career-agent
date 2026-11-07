# CareerAgent Extension

The browser half of [CareerAgent](https://careeragent.fyi): autofills ATS application forms from your profile, saves LinkedIn and Naukri jobs with a Queue button, and tracks what you applied to. Free, with no payments: AI goes through your CareerAgent account (Pro is bought on the website), or through your own Gemini API key straight from your browser. Autofill never clicks Submit. Manifest V3, built with [WXT](https://wxt.dev).

Architecture for the whole product: [career-agent-web/docs/ARCHITECTURE.md](https://github.com/koteshrv/career-agent-web/blob/main/docs/ARCHITECTURE.md).

## What it does

- **Autofill** on Greenhouse (including the new job-boards UI and embedded Greenhouse iframes), Lever, Ashby and Workday from the stored profile, including the resume PDF; saved answers are reused and new questions can be drafted with AI. Indian forms get current/expected CTC, notice period, total experience and current company. Work-authorization questions are left alone until you set your status. `Alt+Shift+F` fills without opening the side panel.
- **Tracking**: once the ATS confirms a submitted application (a thank-you page or message), it is added to the pipeline with a follow-up reminder; the toolbar badge counts follow-ups due.
- **Sign in** (Settings → CareerAgent account): opens careeragent.fyi/extension/connect; the signed-in dashboard mints an extension token (`POST /v1/auth/extension-token`, `cae_…`, 7 days) and hands it over the bridge (`set_hosted_token`). The extension sends it as `Authorization: Bearer cae_…`; `ping` reports its expiry so the dashboard renews it. AI counts toward the account's allowance. Autofill and tracking work signed out.
- **AI through your CareerAgent account**: form field mapping and answer drafts (`src/lib/ai-client.ts`). Running into the plan's AI limit (429), a pause (503) or a missing AI route (404, the AI buttons hide) shows a plain message; autofill keeps working.
- **AI with your own key** (Settings → AI with your own key): paste a Gemini API key and the same two operations run from the background worker straight to `generativelanguage.googleapis.com` (`src/lib/gemini.ts`, key as the `x-goog-api-key` header, never in a URL), with prompts that mirror the API's, so the answers have the same shape. The key is stored in its own `chrome.storage.local` entry (`careeragent_byok`), never in settings, exports or the bridge, and never sent to CareerAgent; requests count against your own Google quota under Google's terms and spend no CareerAgent credits. A failed Google call shows the error and is not retried through our API. One retry on 429 (honouring `Retry-After`, capped at 20 s), a 45 s timeout, capped output tokens, and the key is redacted from every error.
- **Queue on LinkedIn and Naukri**: a button next to Apply/Save on a single job page (`/jobs/view/…`, `currentJobId=…`, Naukri `job-listings-…`). It reads the title, company and job description off the page you have open when you click it. It is saved to the pipeline as Saved, where the dashboard picks it up; nothing is sent. Nothing is clicked, scrolled, paged or fetched for you, and no logged-in session is automated.
- **Bridge** to the dashboard over `externally_connectable`, restricted to the exact origins `https://careeragent.fyi` and `https://jobs.careeragent.fyi`, origin-checked again in code, rate-limited and payload-clamped.

Profile, pipeline, resumes and the sign-in token live in `chrome.storage.local`; the token is kept apart from settings and is never exported or sent over the dashboard bridge. Nothing is fetched at install or run time to change the extension's behaviour.

## Where to get a free Gemini key

Open [Google AI Studio → API keys](https://aistudio.google.com/app/apikey), sign in with a Google account, click **Create API key** and paste it into the extension's Settings → **AI with your own key** → **Test key** → **Save**. The free tier is enough for form help (a few hundred requests a day on `gemini-2.5-flash-lite`, the default; any Gemini model id can be typed in). Google's rate limits and terms apply to your key; CareerAgent never sees it.

## Data sent

To an AI vendor only when you save your own Gemini key: then `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` carries the same payloads as the two AI rows below (field labels, types and options; or the question, job title, company, JD excerpt plus your profile and resume text, without demographic answers), with your key as a header. No OpenAI, Anthropic or Groq hosts, keys or calls.

| When | Signed in (`api.careeragent.fyi`, `cae_` bearer token) | Own Gemini key saved (`generativelanguage.googleapis.com`, your key) | Neither |
|---|---|---|---|
| Signing in | nothing from the extension: careeragent.fyi mints the token and passes it over the bridge | nothing | nothing |
| AI field mapping during autofill | `POST /v1/ai/autofill-map`: field labels, types and options | the same labels, types and options, to Google only | nothing (no AI) |
| Draft with AI on a question | `POST /v1/ai/draft-answer`: the question, job title, company and a JD excerpt (≤1500 chars) | the same, plus your stored profile and resume text (no demographic answers), to Google only | nothing (no AI) |
| Queue on LinkedIn / Naukri | nothing: saved to the extension pipeline | nothing | nothing: saved to the extension pipeline |

With a key saved, nothing goes to `api.careeragent.fyi` for AI even while you are signed in; the bridge `ping` tells the dashboard only `byok: true`, never the key.

Field values from your profile are never sent for mapping; only the form's labels and options are. No cookies are sent.

**Settings → Share anonymous stats with CareerAgent** is on by default (turn it off any time). While it is on, it sends to `api.careeragent.fyi`:

| When | Endpoint | Sent |
|---|---|---|
| You save a job, or the ATS confirms an application | `POST /v1/telemetry/funnel` | the posting's URL and `SAVED` or `APPLIED` |
| You open a job in the side panel | `GET /v1/intelligence/company/<slug>` | the company name as a URL slug |

Never sent with stats: your profile, resume, answers, pipeline, sign-in token, or job description text. Privacy policy: https://careeragent.fyi/privacy

**Settings → Help improve autofill** is on by default (a side-panel line says so with a Turn off button; the switch is in Settings). While it is on and you are signed in, an autofill sends `POST /v1/extension/field-reports` with, for each required question it left empty and each question the AI mapper placed: the ATS name, the page's host, its path with query, fragment and id-like segments removed, the question text, the control's type, tag, role, autocomplete, name and id attributes, its option labels, whether it is required, the canonical key it mapped to (the key the AI chose, for AI-mapped fields), why it was not filled (or `ai_mapped`), and the extension version. Never what you typed or chose, your profile, resume, answers or email. The same call to `/v1/ai/autofill-map` carries the ATS name and only the questions no rule knew (never identity numbers, demographics, consent, relocation or "how did you hear"). See `src/lib/autofill/fieldreport.ts`.

## Layout

```text
entrypoints/
  background.ts        service worker: badge, autofill shortcut, side panel/content messages, dashboard bridge, API calls
  content.ts           injected on ATS pages (and their frames): extraction, autofill, submit watch, inline AI helper
  jobboards.content.ts LinkedIn /jobs/* and Naukri job-listings pages: the Queue button
  sidepanel/           React side panel: This job, Pipeline, Profile, Settings
src/
  lib/bridge.ts        actions the dashboard may call, with origin and payload checks
  lib/messages.ts      typed internal message bus
  lib/sanitize.ts      deep clamps for everything that crosses a boundary
  lib/ai-client.ts     mapLabelsWithAI / draftAnswer for content scripts (messages to the background)
  lib/backend.ts       sign-in token, AI routes and errors, Queue saves; routes AI to gemini.ts when a key is saved
  lib/gemini.ts        bring your own key: Gemini REST client, mirrored prompts, redaction, 429 retry
  lib/jobboards.ts     LinkedIn / Naukri job id, page reading for the Queue button
  lib/autofill/        field matching, saved answers, resume attachment
  lib/storage.ts       chrome.storage.local access, several resumes with one upload PDF
  lib/telemetry.ts     the stats calls listed under Data sent
  lib/submit-watch.ts  marks Applied only after the ATS confirms the submission
tests/                 node:test suites
```

## Develop

```bash
npm install
npm run dev          # writes .output/chrome-mv3-dev with HMR; load it unpacked at chrome://extensions
npm run build        # production build in .output/chrome-mv3
npm test             # node:test suites
```

Pairing a dev build with the dashboard: the dev build has its own extension id. Paste it into the dashboard's Settings → Extension ID (or set `VITE_EXTENSION_ID` in the dashboard's `.env.local`). Dev builds also accept messages from `http://localhost/*`.

Reload the extension at chrome://extensions after a build; Chrome caches the manifest and icons until you do.

## Permissions

Each one, with the feature that needs it, is justified in [store/LISTING.md](store/LISTING.md).

- `storage`, `unlimitedStorage` (resume PDFs), `activeTab` + `scripting` (autofill on any other ATS, injected into the tab you click the toolbar button or press Alt+Shift+F on).
- `sidePanel`: the toolbar button opens the assistant in Chrome's side panel (no install warning).
- Host permissions: the four ATS families (`*.greenhouse.io`, `*.lever.co`, `*.ashbyhq.com`, `*.myworkdayjobs.com`) and `https://api.careeragent.fyi` (AI, stats).
- Content scripts (also host access): `https://www.linkedin.com/jobs/*` and `https://www.naukri.com/job-listings-*`, for the Queue button only.
- Optional host permissions (`https://*/*`, `http://*/*`): none at install. The side panel's "Allow on all sites" button asks Chrome once, so the panel can see which job is open on any careers page and autofill it; decline and the toolbar click (activeTab) still works one page at a time. Your own Gemini key needs none either: Google answers the CORS preflight for `chrome-extension://` origins, so the worker's fetch is allowed by the manifest's `connect-src` alone.
- Content security policy: no WebAssembly; `connect-src` is `'self'`, the API host and `https://generativelanguage.googleapis.com`.

Install warning: Chrome's "Read and change your data on a number of websites", whose details list greenhouse.io, lever.co, ashbyhq.com, myworkdayjobs.com, api.careeragent.fyi, www.linkedin.com and www.naukri.com.

## License

MIT.

## Verify what you installed

Each GitHub release carries `SHA256SUMS`, the hash of every file in the built extension. The Chrome Web Store re-signs the package, so the zip itself never matches; the files inside do:

```bash
node scripts/verify.mjs "<browser profile>/Extensions/<extension id>/<version>" SHA256SUMS
```

It prints `OK` when every file matches, or lists the files that differ, are extra or are missing. To reproduce the build yourself: `npm ci && npx wxt build`, then hash `.output/chrome-mv3` the same way.
