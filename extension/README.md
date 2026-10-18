# CareerAgent Extension

The browser half of [CareerAgent](https://careeragent.fyi): autofills ATS application forms from your profile, saves LinkedIn and Naukri jobs with a Queue button, and tracks what you applied to. Free, with no API keys and no payments: AI goes through your CareerAgent account (Pro is bought on the website). Autofill never clicks Submit. It also typesets LaTeX resumes locally with a bundled pdfTeX. Manifest V3, built with [WXT](https://wxt.dev).

Architecture for the whole product: [career-agent-web/docs/ARCHITECTURE.md](https://github.com/koteshrv/career-agent-web/blob/main/docs/ARCHITECTURE.md).

## What it does

- **Autofill** on Greenhouse (including the new job-boards UI and embedded Greenhouse iframes), Lever, Ashby and Workday from the stored profile, including the resume PDF; saved answers are reused and new questions can be drafted with AI. Indian forms get current/expected CTC, notice period, total experience and current company. Work-authorization questions are left alone until you set your status. `Alt+Shift+F` fills without opening the popup.
- **Tracking**: once the ATS confirms a submitted application (a thank-you page or message), it is added to the pipeline with a follow-up reminder; the toolbar badge counts follow-ups due.
- **Sign in** (Settings → CareerAgent account): opens careeragent.fyi/extension/connect; the signed-in dashboard mints an extension token (`POST /v1/auth/extension-token`, `cae_…`, 7 days) and hands it over the bridge (`set_hosted_token`). The extension sends it as `Authorization: Bearer cae_…`; `ping` reports its expiry so the dashboard renews it. AI counts toward the account's allowance. Autofill and tracking work signed out.
- **AI through your CareerAgent account, never a vendor key**: form field mapping and answer drafts (`src/lib/ai-client.ts`). Running into the plan's AI limit (429), a pause (503) or a missing AI route (404, the AI buttons hide) shows a plain message; autofill keeps working.
- **Queue on LinkedIn and Naukri**: a button next to Apply/Save on a single job page (`/jobs/view/…`, `currentJobId=…`, Naukri `job-listings-…`). It reads the title, company and job description off the page you have open when you click it. It is saved to the pipeline as Saved, where the dashboard picks it up; nothing is sent. Nothing is clicked, scrolled, paged or fetched for you, and no logged-in session is automated.
- **LaTeX**: resumes are compiled inside the extension by a WebAssembly pdfTeX with a static TeX Live subset, so no network is needed and nothing leaves the browser.
- **Bridge** to the dashboard over `externally_connectable`, restricted to the exact origins `https://careeragent.fyi` and `https://jobs.careeragent.fyi`, origin-checked again in code, rate-limited and payload-clamped.

Profile, pipeline, resumes and the sign-in token live in `chrome.storage.local`; the token is kept apart from settings and is never exported or sent over the dashboard bridge. Nothing is fetched at install or run time to change the extension's behaviour.

## Data sent

Never to an AI vendor: the extension has no Gemini, OpenAI, Anthropic or Groq hosts, keys or calls.

| When | Signed in (`api.careeragent.fyi`, `cae_` bearer token) | Signed out |
|---|---|---|
| Signing in | nothing from the extension: careeragent.fyi mints the token and passes it over the bridge | nothing |
| AI field mapping during autofill | `POST /v1/ai/autofill-map`: field labels, types and options | nothing (no AI) |
| Draft with AI on a question | `POST /v1/ai/draft-answer`: the question, job title, company and a JD excerpt (≤1500 chars) | nothing (no AI) |
| Queue on LinkedIn / Naukri | nothing: saved to the extension pipeline | nothing: saved to the extension pipeline |

Field values from your profile are never sent for mapping; only the form's labels and options are. No cookies are sent.

**Settings → Share anonymous stats with CareerAgent** is off by default. Only when you turn it on, it sends to `api.careeragent.fyi`:

| When | Endpoint | Sent |
|---|---|---|
| You save a job, or the ATS confirms an application | `POST /v1/telemetry/funnel` | the posting's URL and `SAVED` or `APPLIED` |
| You open a job in the popup | `GET /v1/intelligence/company/<slug>` | the company name as a URL slug |

Never sent with stats: your profile, resume, answers, pipeline, sign-in token, or job description text. Privacy policy: https://careeragent.fyi/privacy

## Layout

```text
entrypoints/
  background.ts        service worker: badge, autofill shortcut, popup/content messages, dashboard bridge, API calls
  content.ts           injected on ATS pages (and their frames): extraction, autofill, submit watch, inline AI helper
  jobboards.content.ts LinkedIn /jobs/* and Naukri job-listings pages: the Queue button
  offscreen/           hidden page hosting the pdfTeX Web Worker (service workers cannot spawn workers)
  popup/               React popup: This job, Pipeline, Profile, Settings
src/
  lib/bridge.ts        actions the dashboard may call, with origin and payload checks
  lib/messages.ts      typed internal message bus
  lib/sanitize.ts      deep clamps for everything that crosses a boundary
  lib/ai-client.ts     mapLabelsWithAI / draftAnswer for content scripts (messages to the background)
  lib/backend.ts       sign-in token, AI routes and errors, Queue saves
  lib/jobboards.ts     LinkedIn / Naukri job id, page reading for the Queue button
  lib/latex/           template, engine client, offscreen compile
  lib/autofill/        field matching, saved answers, resume attachment
  lib/storage.ts       chrome.storage.local access, several resumes with one upload PDF
  lib/telemetry.ts     the opt-in stats calls listed under Data sent
  lib/submit-watch.ts  marks Applied only after the ATS confirms the submission
public/latex/          pdfTeX engine (SwiftLaTeX, EPL-2.0)
public/texlive/        static TeX Live subset (see public/texlive/README.md)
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

- `storage`, `unlimitedStorage` (resume PDFs and LaTeX sources), `activeTab` + `scripting` (autofill on any other ATS, injected into the tab you click the toolbar button or press Alt+Shift+F on), `offscreen` (LaTeX worker).
- Host permissions: the four ATS families (`*.greenhouse.io`, `*.lever.co`, `*.ashbyhq.com`, `*.myworkdayjobs.com`) and `https://api.careeragent.fyi` (AI, opt-in stats).
- Content scripts (also host access): `https://www.linkedin.com/jobs/*` and `https://www.naukri.com/job-listings-*`, for the Queue button only.
- No optional host permissions and no runtime permission prompts.
- Content security policy: WebAssembly for pdfTeX; `connect-src` is `'self'` and the API host.

Install warning: Chrome's "Read and change your data on a number of websites", whose details list greenhouse.io, lever.co, ashbyhq.com, myworkdayjobs.com, api.careeragent.fyi, www.linkedin.com and www.naukri.com.

## License

MIT for this repository's code. Vendored components keep their own licenses: SwiftLaTeX pdfTeX (EPL-2.0), TeX Live files (their respective free licenses, listed upstream), career-ops prompts (see career-ops.org).
