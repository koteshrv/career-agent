# CareerAgent Extension

The browser half of [CareerAgent](https://careeragent.fyi): autofills ATS application forms from your profile, saves jobs from any page (including LinkedIn and Naukri) from the side panel, and tracks what you applied to. Autofill never clicks Submit. Manifest V3, built with [WXT](https://wxt.dev). MIT licensed.

It runs in one of three **modes**, chosen at the top of Settings:

| Mode | Where AI and your data go | You need |
|---|---|---|
| **CareerAgent account** (`cloud`, the default) | the hosted API at `api.careeragent.fyi`, with your account's AI allowance | a careeragent.fyi account |
| **My own server** (`local`) | the CareerAgent server you run yourself (default `http://localhost:8080`), same `/v1` routes as the hosted API | the server (see [Run it yourself](#run-it-yourself)) and its token `cas_…` |
| **My own AI key** (`byok`) | straight from the extension to the AI provider you pick (Gemini, Anthropic, or any OpenAI-compatible endpoint). No CareerAgent server at all | a provider key (or a local OpenAI-compatible server such as Ollama) |

The hosted behaviour is unchanged; the other two modes are additions.

## What it does

- **Autofill** on Greenhouse (including the new job-boards UI and embedded Greenhouse iframes), Lever, Ashby and Workday from the stored profile, including the resume PDF (pick it in the side panel's Resume row, above Autofill: a tailored draft the dashboard sent with "Use in extension", or any PDF resume in your account; the primary is the default); saved answers are reused and new questions can be drafted with AI. Indian forms get current/expected CTC, notice period, total experience and current company. Work-authorization questions are left alone until you set your status. `Alt+Shift+F` fills without opening the side panel.
- **Tracking**: once the ATS confirms a submitted application (a thank-you page or message), it is added to the pipeline with a follow-up reminder; the toolbar badge counts follow-ups due.
- **Sign in** (Settings → CareerAgent account): opens careeragent.fyi/extension/connect; the signed-in dashboard mints an extension token (`POST /v1/auth/extension-token`, `cae_…`, 7 days) and hands it over the bridge (`set_hosted_token`). The extension sends it as `Authorization: Bearer cae_…`; `ping` reports its expiry so the dashboard renews it. AI counts toward the account's allowance.
- **AI**: form field mapping and answer drafts (`src/lib/ai-client.ts`), through the active mode (`src/lib/mode.ts` decides where every call goes). Running into the plan's AI limit (429), a pause (503) or a missing AI route (404, the AI buttons hide) shows a plain message; autofill keeps working.
- **Modes** (Settings, top): a connection test per mode (`GET /v1/selfhost/status` for a local server, a one-word completion for your own key). Choosing a mode asks the browser for access to exactly that server or provider at that moment.
- **Bridge** to the dashboard over `externally_connectable`, restricted to the exact origins `https://careeragent.fyi` and `https://jobs.careeragent.fyi`, origin-checked again in code, rate-limited and payload-clamped.

Profile, pipeline, resumes, the sign-in token, the local-server token and the AI key live in `chrome.storage.local`. Tokens and keys are kept apart from settings and are never exported, never sent over the dashboard bridge, and sent only to the server or provider they belong to (in a header, never a URL). In the local and own-key modes there is no dashboard bridge to the extension, so Settings has a profile and resume editor. Nothing is fetched at install or run time to change the extension's behaviour.

## Data sent

Where AI requests go depends on the mode. What each one carries:

| When | Carries | Cloud: `api.careeragent.fyi` (`cae_` token) | Local: your server (`cas_` token) | Own key: your provider |
|---|---|---|---|---|
| AI field mapping during autofill | field labels, types and options (never your profile values) | `POST /v1/ai/autofill-map` | `POST /v1/ai/autofill-map` | the provider's chat API |
| Open questions during autofill | the questions, job title, company and a JD excerpt (≤1500 chars). In own-key mode also a digest of your profile (roles, skills, summary, resume text: no email, phone, address or demographics) so the draft can be written | `POST /v1/ai/answer-form` | `POST /v1/ai/answer-form` | the provider's chat API |
| Side panel on a job page | URL, title, company, location; the posting text only when you click Evaluate with AI | `POST /v1/ai/score-page` (score stored on your account) | `POST /v1/ai/score-page` | not available: fit scores need the CareerAgent job index, so the panel says so |
| Save to pipeline | the posting (URL, title, company, description) | to your account queue | stays in the browser | stays in the browser |
| Resume from your account | a PDF fetched, never uploaded | `GET /v1/resumes…` | `GET /v1/resumes…` | not available (use the PDF in Settings → Profile) |

**Own-key mode sends form labels, question text, the job title, company and excerpt, and the profile digest above to the AI provider you chose**, under that provider's own terms and retention. The key goes only to that provider's own address. Nothing goes to CareerAgent's servers except the anonymous stats below (if you keep them on). No cookies are sent in any mode.

In the cloud and local modes, field values from your profile are never sent for mapping; only the form's labels and options are.

**Settings → Share anonymous data with CareerAgent** is on by default in every mode (turn it off any time; the switch stays visible in Settings in all three). While it is on, it sends to `api.careeragent.fyi` and only there, never to your own server or AI provider:

| When | Endpoint | Sent |
|---|---|---|
| You save a job, or the ATS confirms an application | `POST /v1/telemetry/funnel` | the posting's URL and `SAVED` or `APPLIED` |
| You open a job in the side panel | `GET /v1/intelligence/company/<slug>` | the company name as a URL slug |

Never sent with stats: your profile, resume, answers, pipeline, sign-in token, or job description text. Privacy policy: https://careeragent.fyi/privacy

**Help improve autofill** is part of the same Settings switch. It needs a CareerAgent account, so it sends nothing in the local and own-key modes. While it is on and you are signed in to CareerAgent in cloud mode, an autofill sends `POST /v1/extension/field-reports` with, for each required question it left empty and each question the AI mapper placed: the ATS name, the page's host, its path with query, fragment and id-like segments removed, the question text, the control's type, tag, role, autocomplete, name and id attributes, its option labels, whether it is required, the canonical key it mapped to (the key the AI chose, for AI-mapped fields), why it was not filled (or `ai_mapped`), and the extension version. Never what you typed or chose, your profile, resume, answers or email. The same call to `/v1/ai/autofill-map` carries the ATS name and only the questions no rule knew (never identity numbers, demographics, consent, relocation or "how did you hear"). See `src/lib/autofill/fieldreport.ts`.

## Layout

```text
entrypoints/
  background.ts        service worker: badge, autofill shortcut, side panel/content messages, dashboard bridge, API calls
  content.ts           injected on ATS pages (and their frames): extraction, autofill, submit watch, inline AI helper
  sidepanel/           React side panel: This job, Pipeline, Profile, Settings
src/
  lib/bridge.ts        actions the dashboard may call, with origin and payload checks
  lib/messages.ts      typed internal message bus
  lib/sanitize.ts      deep clamps for everything that crosses a boundary
  lib/ai-client.ts     mapLabelsWithAI / draftAnswer for content scripts (messages to the background)
  lib/mode.ts          the three modes: config, validation, where each call goes (routeFor), permission requests
  lib/hosts.ts         the hosts extension pages may call (manifest CSP connect-src)
  lib/providers.ts     Gemini / Anthropic / OpenAI-compatible request builders, errors, key redaction
  lib/byok.ts          field mapping and answer drafts straight from the provider (own-key mode)
  lib/modetest.ts      the Settings connection test per mode
  lib/backend.ts       sign-in token, AI routes (hosted, local server or provider) and errors, Queue saves
  lib/jobboards.ts     LinkedIn / Naukri job id and page reading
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
npm test             # node:test suites (includes a stub self-host server in tests/)
```

Pairing a dev build with the dashboard: the dev build has its own extension id. Paste it into the dashboard's Settings → Extension ID (or set `VITE_EXTENSION_ID` in the dashboard's `.env.local`). Dev builds also accept messages from `http://localhost/*`.

Reload the extension at chrome://extensions after a build; Chrome caches the manifest and icons until you do.

## Permissions

Each one, with the feature that needs it, is justified in [store/LISTING.md](store/LISTING.md).

- `storage`, `unlimitedStorage` (resume PDFs), `activeTab` + `scripting` (autofill on any other ATS, injected into the tab you click the toolbar button or press Alt+Shift+F on).
- `sidePanel`: the toolbar button opens the assistant in Chrome's side panel (no install warning).
- Host permissions: the four ATS families (`*.greenhouse.io`, `*.lever.co`, `*.ashbyhq.com`, `*.myworkdayjobs.com`) and `https://api.careeragent.fyi` (AI in cloud mode, stats).
- Host access to every http(s) site (`https://*/*`, `http://*/*`), granted at install: the side panel has to read the open tab (its URL, the posting, an application form embedded from another site) on any company careers page, and Chrome hides all of that without it. Pages are read only for the tab you have open; nothing is read in the background, clicked or submitted.
- Optional host permissions (`http://localhost/*`, `http://127.0.0.1/*`, `https://*/*`), requested when you pick the local or own-key mode, for exactly the server or provider you entered. Because the install-time grant above already covers every site, Chrome shows no extra prompt today; browsers that treat host access as optional (Firefox) ask once.
- Autofill and Save require a signed-in CareerAgent account in cloud mode: signed out, the buttons send you to sign in. The other modes need no account.
- Content security policy: no WebAssembly; `connect-src` is `'self'`, the API host, `http://localhost:*` and `http://127.0.0.1:*` (your own server, the CLI bridge, Ollama), and the named providers in `src/lib/hosts.ts`: Gemini, Anthropic, OpenAI, OpenRouter, Groq, Mistral, DeepSeek, Together, xAI. Any other OpenAI-compatible provider works through a local proxy at one of the localhost addresses.

Install warning: Chrome's "Read and change all your data on all websites".

## Run it yourself

The extension needs no CareerAgent account. Build it (`npm ci && npm run build`, then load `.output/chrome-mv3` unpacked at chrome://extensions), open the side panel → Settings, and pick one of:

**My own AI key** (no server at all)
1. Choose *My own AI key*, then a provider: Gemini, Anthropic, or OpenAI-compatible (OpenAI, OpenRouter, Groq, Mistral, DeepSeek, Together, xAI, Ollama, the CLI bridge).
2. Paste the key and, if you like, change the model. For a local OpenAI-compatible server, set the base URL (the host CLI bridge is `http://localhost:8765/v1`; Ollama is `http://localhost:11434/v1`); a key is optional there.
3. Press *Test connection*. Autofill field mapping and AI answer drafts now call the provider directly from the extension. Add your profile and resume PDF under Settings → Profile (there is no dashboard in this mode). Fit scores, account resumes and the job index are hidden: they need a CareerAgent server.

**My own server** (the full self-hosted CareerAgent: job index, profile, scoring)
1. Start the server (`docker compose up`, see the [CareerAgent self-host guide](https://github.com/koteshrv/career-agent)) and copy the token from its web app: Settings → Self-host. It starts with `cas_`.
2. Choose *My own server*, keep `http://localhost:8080` or enter your address (plain `http` is accepted for localhost and 127.0.0.1 only; anything else must be `https`), paste the token, press *Test connection*. It calls `GET /v1/selfhost/status`.
3. Everything the hosted extension does (autofill mapping, drafts, scoring, account resumes) goes to your server with `Authorization: Bearer cas_…`. There are no credits.

Switching modes never deletes data. Anonymous stats stay on by default in every mode and go to `api.careeragent.fyi`; turn them off in Settings.

## Contributing and security

[CONTRIBUTING.md](CONTRIBUTING.md) for the dev loop and the rules that are checked in tests; [SECURITY.md](SECURITY.md) to report a vulnerability.

## Related folders

The [self-host stack](../README.md) (docker compose), [web](../web), [api](../api), [seeder](../seeder).

## License

MIT. See [LICENSE](LICENSE).

## Verify what you installed

Each GitHub release carries `SHA256SUMS`, the hash of every file in the built extension. The Chrome Web Store re-signs the package, so the zip itself never matches; the files inside do:

```bash
node scripts/verify.mjs "<browser profile>/Extensions/<extension id>/<version>" SHA256SUMS
```

It prints `OK` when every file matches, or lists the files that differ, are extra or are missing. To reproduce the build yourself: `npm ci && npx wxt build`, then hash `.output/chrome-mv3` the same way.

## Layout

```mermaid
flowchart LR
  Page[ATS or job page] --> CS[content script]
  CS --> BG[background worker]
  Panel[side panel] --> BG
  BG -->|"Bearer cae_ token"| API[CareerAgent API]
  Dash[careeragent.fyi] -->|"externally_connectable bridge"| BG
```

Commands (npm scripts in `package.json`): `npm run dev`, `npm run dev:firefox`, `npm run build`, `npm run build:firefox`, `npm run zip`, `npm run zip:store`, `npm run zip:firefox`, `npm run compile`, `npm test`.

Environment variable names: `STORE_BUILD` (build-time flag). No runtime secrets are stored in the repo.

Key directories: `entrypoints/` (background, content, sidepanel), `src/`, `store/`, `tests/`.
