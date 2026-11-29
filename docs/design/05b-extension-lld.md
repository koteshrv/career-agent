# 05b Extension LLD

- **Purpose**: low-level design of `extension/`: Manifest V3 configuration, runtime contexts, message buses, modes, API calls, storage keys, autofill and fit scoring, and release packaging.
- **Audience**: extension, backend and full-stack engineers.
- **Source files**: `extension/{package.json,wxt.config.ts,AGENTS.md,store/LISTING.md}`, `extension/entrypoints/{background.ts,content.ts,sidepanel/App.tsx}`, `extension/src/lib/{bridge,backend,mode,byok,providers,storage,jobscan,telemetry,messages}.ts`, `extension/src/lib/autofill/{index,fieldreport}.ts`, `extension/src/components/FitCard.tsx`, `extension/src/types/index.ts`, `web/src/lib/extensionBridge.ts`, `web/src/context/AuthContext.tsx`.

The extension is a WXT and React Manifest V3 app that scores job postings, autofills ATS forms and tracks applications, with all candidate data in `chrome.storage.local`.
It talks to the CareerAgent API only for AI calls and anonymous telemetry, and to the web app over an origin-checked external bridge limited to 30 calls per minute.

> **Modes.** Since 1.7.0 the extension has three modes, chosen at the top of Settings and decided in one place (`extension/src/lib/mode.ts`, `routeFor`): **cloud** (the hosted account at `api.careeragent.fyi`, `cae_` token from the dashboard), **local** (a [self-hosted](../ARCHITECTURE.md) CareerAgent server, default `http://localhost:8080`, `cas_` token pasted from its Settings) and **byok** (no server: the user's own Gemini, OpenAI-compatible or Anthropic key, called straight from the service worker; no job index, no server-side scoring, no account resumes). Anonymous stats always go to the hosted API in every mode and obey the Settings switch. This page describes the cloud mode unless it says otherwise.

The version is in `extension/package.json` (the store text in `extension/store/LISTING.md` records the last listed version and may lag).

---

## 1. Manifest and security boundaries

Built with WXT (`extension/wxt.config.ts`).

| Permission | Purpose |
| --- | --- |
| `storage` | profile, answers, tracker, tokens in `chrome.storage.local` |
| `activeTab` | tab URL and title on user action |
| `scripting` | inject content scripts and extractors |
| `unlimitedStorage` | lifts the 10 MB quota for base64 resume files |
| `sidePanel` | native side panel UI |

- **Host permissions**: `*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`, `*://*.myworkdayjobs.com/*`, the API host, plus `https://*/*` and `http://*/*` so the panel can read postings on arbitrary career sites. `optional_host_permissions` (`localhost`, `127.0.0.1`, `https://*/*`) are requested when the user picks the local or BYOK mode (`src/lib/mode.ts`); on Chrome the broad grant above makes that prompt a no-op.
- **Shortcut**: `autofill`, default `Alt+Shift+F`, runs `runAutofillOnActiveTab()`.
- **CSP for extension pages**: `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, and a `connect-src` limited to the CareerAgent API, the AI providers BYOK mode supports (`src/lib/hosts.ts`) and localhost.
- **Externally connectable** (Chrome only): `https://careeragent.fyi/*` and `https://jobs.careeragent.fyi/*`, plus `http://localhost/*` in development builds. No wildcard subdomains.
- **Firefox**: a `browser_specific_settings.gecko` block and `build:firefox` / `zip:firefox` scripts exist; the external bridge is Chrome only.

---

## 2. Runtime contexts

```mermaid
flowchart TD
    Web["Web dashboard careeragent.fyi"] -->|"runtime.sendMessage externally_connectable"| BG
    SP["Side panel entrypoints/sidepanel"] -->|"request()"| BG
    BG["Background service worker"] <-->|"requestTab() and listen()"| CS["Content script entrypoints/content.ts"]
    CS --> Page["Employer ATS page DOM"]
    BG -->|"HTTPS"| API["api.careeragent.fyi"]
```

*The background worker is the hub between the web app, side panel, content scripts and the API.*

1. **Background worker** (`extension/entrypoints/background.ts`): an internal listener for side panel and content messages, `listenExternal()` for the dashboard bridge; handles badge counts, the shortcut and API calls.
2. **Content script** (`entrypoints/content.ts`): static on Greenhouse, Lever, Ashby and Workday with `allFrames: true`, `runAt: 'document_idle'`; injected on demand elsewhere via `chrome.scripting.executeScript`. Does DOM extraction, field scanning, input population and submit interception.
3. **Side panel** (`entrypoints/sidepanel/App.tsx`): Job Inspector, `FitCard`, autofill trigger, pipeline view, settings.
4. **Bridge** (`src/lib/bridge.ts`): origin check and a 30 requests per minute limiter.

---

## 3. Internal messages

Typed request and response over `chrome.runtime.sendMessage` and `chrome.tabs.sendMessage` (`extension/src/lib/messages.ts`).

### 3.1 Background handlers

| Action | From | Effect |
| --- | --- | --- |
| `AI_AUTOFILL_MAP` | side panel, content | calls `/v1/ai/autofill-map` for unknown fields |
| `AI_ANSWER_FORM` | side panel, content | calls `/v1/ai/answer-form` for open questions |
| `AI_SCORE_PAGE` | `FitCard` | `/v1/ai/score-page`; `check: true` reads the cache free, `check: false` costs 0.5 credit |
| `AI_STATUS` | side panel | AI availability and remaining credits |
| `QUEUE_JOB` | side panel | adds to the local pipeline as `SAVED`, sends nothing to the API |
| `QUEUE_STATE` | side panel | whether the URL is already tracked |
| `GET_SAVED_ANSWER`, `SAVE_ANSWER`, `SAVE_ANSWERS` | content, side panel | local answer bank `careeragent_answers` |
| `APPLICATION_SUBMITTED` | content | records the applied job in `careeragent_applications`, fires telemetry |
| `COMPANY_SIGNAL` | side panel | fetches the hiring signal from the API |
| `SAVE_JOB` | side panel | adds to the tracker as `SAVED` |
| `GET_UPLOAD_RESUME` | side panel | name of the primary resume |
| `RUN_AUTOFILL_ON_ACTIVE_TAB` | side panel, shortcut | full autofill run |
| `SEND_FIELD_REPORTS` | side panel | anonymised field mappings to `/v1/extension/field-reports` |

### 3.2 Content handlers

`PING` (liveness), `EXTRACT_JOB_DETAILS` (title, employer, location, description), `AUTOFILL_APPLICATION` (match, fill, attach resume, AI answers), `MATCH_SKILLS` (matched and missing skills).

---

## 4. External bridge

`chrome.runtime.onMessageExternal` (`extension/src/lib/bridge.ts`).

- `isAllowedOrigin`: exact origins from the manifest patterns; wildcard subdomains are rejected as a defence against subdomain takeover. Disallowed origins are dropped silently.
- `takeToken`: 30 calls per minute in one global bucket; excess answers `RATE_LIMITED`.
- The bridge never returns extension settings or secret keys.

`handleExternal` actions:

| Action | Effect |
| --- | --- |
| `ping` | version, hosted-token state and the mode name only (`cloud`, `local` or `byok`: no URL, token or key) |
| `set_hosted_token`, `clear_hosted_token` | store or drop the `cae_` token minted by the web app |
| `get_state` | `profile`, `applications` and `deleted` (see section 6) |
| `save_profile`, `upsert_application`, `delete_application` | write through `sanitizeProfile` / `sanitizeApplication`; a delete records a tombstone |
| `save_resume`, `get_resume_meta` | a base64 PDF up to 5 MB, or its metadata |
| `list_resumes`, `add_resume`, `get_resume`, `delete_resume`, `set_upload_resume` | multi-resume store (PDF, LaTeX, Markdown, text); `get_resume` returns text sources only, PDF bytes stay in the extension |
| `export_data`, `import_data` | whole-store export; import in `merge` or `replace` mode |
| `evaluate_jobs`, `parse_resume_for_filters`, `parse_resume`, `generate_material` | refused with `NOT_SUPPORTED`: AI runs on the account through the hosted `/v1/ai/*` routes, not inside the extension |

---

## 5. API calls

Cloud mode, through `extension/src/lib/backend.ts` and `src/lib/telemetry.ts`; `routeFor` in `src/lib/mode.ts` picks the base URL per mode (the local server exposes the same `/v1` routes).

| Method | Endpoint | Caller | Auth |
| --- | --- | --- | --- |
| POST | `/v1/ai/autofill-map` | `autofillMap()` | bearer |
| POST | `/v1/ai/answer-form` | `answerForm()` | bearer |
| POST | `/v1/ai/score-page` | `scorePage()` | bearer |
| GET | `/v1/ai/usage` | `aiStatus()` | bearer |
| POST | `/v1/auth/extension-token/refresh` | `freshConnection()`: swaps the token for a new one when it ends within two days | bearer |
| GET | `/v1/resumes` | `hostedResume()` | bearer |
| POST | `/v1/resumes/:id/file-token` | `hostedResume()` | bearer |
| POST | `/v1/telemetry/funnel` | `sendFunnel()` | anonymous |
| GET | `/v1/intelligence/company/:slug` | `companySignal()` | anonymous |
| POST | `/v1/extension/field-reports` | `sendFieldReports()` in `src/lib/autofill/fieldreport.ts` | anonymous |

Route semantics are in pages 04a and 04b. In BYOK mode the first three AI calls are replaced by `src/lib/byok.ts` and `src/lib/providers.ts` (same inputs and outputs, so autofill does not know which answered); what leaves the browser goes only to the provider the user chose (form labels for mapping; questions, a posting excerpt and a profile digest for answers; never contact details, demographics or saved answers).

### 5.1 Tokens and errors

- Stored under `careeragent_connection` as mode, token, expiry and email (`extension/src/lib/storage.ts`).
- No login UI of its own: the signed-in web app mints a token with `POST /v1/auth/extension-token` (7-day life, bound to `users.ext_epoch`, so signing out on the web revokes it) and pushes it with `set_hosted_token` (`web/src/context/AuthContext.tsx`). The local-server token (`cas_`) and BYOK key are pasted by the user in Settings.
- HTTP 401 becomes `BridgeError('UNAUTHENTICATED')` and clears the token; 402 or `ai_limit` becomes `AI_LIMIT`; 503 `ai_paused` becomes `AI_PAUSED`, and autofill still works.

---

## 6. Local storage (`chrome.storage.local`)

Keys are defined in `extension/src/lib/storage.ts`. All are local to the browser.

| Key | Type | Contents |
| --- | --- | --- |
| `careeragent_profile` | `CandidateProfile` | name, contact, history, education, skills, URLs |
| `careeragent_applications` | `TrackedApplication[]` | status, dates, notes, salary, ATS type, follow-up flags |
| `careeragent_deleted_applications` | `Record<string, number>` | tombstones: application id to the time it was deleted in the extension. The dashboard reads it through `get_state.deleted` to drop the same job from the account; entries are kept 30 days, then forgotten |
| `careeragent_settings` | `ExtensionSettings` | `autoTrackOnSubmit`, `autoTrackOnAutofill`, `notificationsEnabled`, `followUpDays`, `shareAnonymousStats`, `statsNoticeSeen`, `shareFieldReports` (`src/types/index.ts`) |
| `careeragent_answers` | `Record<string, SavedAnswer>` | learned answer bank |
| `careeragent_resume` | `StoredResume or null` | primary resume |
| `careeragent_resumes` | `StoredResume[]` | uploaded resumes (PDF, LaTeX, Markdown, text) |
| `careeragent_account_resume` | cached | the account resume picked for upload |
| `careeragent_connection` | `Connection` | hosted token state: token, expiry, email |
| `careeragent_mode` | `ModeConfig` | active mode and the local server URL and token |
| `careeragent_byok` | `ByokConfig` | provider kind, key, model, base URL (never leaves the browser except as the provider call's header) |
| `careeragent_label_keys` | map | learned label to profile key |
| `careeragent_theme` | `light`, `dark` or null | theme |

---

## 7. Scan, autofill, fit score

### 7.1 Multi-frame scan (`extension/src/lib/jobscan.ts`)

`scanJob(tabId)` sends `EXTRACT_JOB_DETAILS` to all frames, takes the first real employer and title (dropping placeholders such as `careers`), the longest description up to 12,000 characters, and the top-level tab URL instead of an iframe URL.

### 7.2 Autofill (`extension/src/lib/autofill/index.ts`)

1. Find inputs, selects, textareas and contenteditable elements and read labels, `name`, `id`, `aria-label`.
2. Match standard fields by regex (names, email, phone, LinkedIn, GitHub, portfolio, location, pronouns).
3. Look up `careeragent_answers`.
4. Fall back to `/v1/ai/autofill-map` and `/v1/ai/answer-form` (one request for the whole form's open questions, because the account pays per request).
5. Dispatch `focus`, `input`, `change` and `blur` so framework state updates.
6. Convert the stored base64 resume to a `File` and fire `change` on file inputs.

`CANONICAL_KEYS` in `src/lib/ai-client.ts` must equal the server's field mapper (hosted and self-host); change them together.

### 7.3 Fit score (`extension/src/components/FitCard.tsx`)

`scorePage(page, check=true)` shows a cached score free; "Score fit" calls it with `check=false` for 0.5 credit. The API score out of 100 is shown as-is; the verdict maps `PASS` to Good fit, `MARGINAL` to Partial fit, `FAIL` to Weak fit.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant SP as Side panel FitCard
    participant BG as Background
    participant CS as Content script
    participant API as API
    participant ST as chrome.storage.local
    U->>SP: open panel on job page
    SP->>BG: scanJob(tabId)
    BG->>CS: EXTRACT_JOB_DETAILS
    CS-->>BG: JobDetails
    BG-->>SP: JobDetails
    SP->>BG: AI_SCORE_PAGE check true
    BG->>API: POST /v1/ai/score-page check true
    alt score exists
        API-->>SP: cached score, 0 credits
    else none
        U->>SP: Score fit
        SP->>BG: AI_SCORE_PAGE check false
        BG->>API: POST /v1/ai/score-page
        API-->>SP: score, 0.5 credit
    end
    U->>SP: Save to pipeline
    SP->>BG: SAVE_JOB
    BG->>ST: addApplication status SAVED
    BG->>API: POST /v1/telemetry/funnel stage SAVED
```

*Cache-first scoring, then saving locally with an anonymous funnel event.*

```mermaid
sequenceDiagram
    autonumber
    participant W as Web careeragent.fyi
    participant BG as Background bridge.ts
    participant ST as storage careeragent_connection
    participant API as API
    W->>BG: sendMessage ping
    BG->>BG: isAllowedOrigin and takeToken
    BG->>ST: read hosted token state
    BG-->>W: status ok, version, hosted state, mode
    alt token missing or near expiry
        W->>API: POST /v1/auth/extension-token
        API-->>W: token cae_..., expiresAt
        W->>BG: set_hosted_token
        BG->>ST: persist token
        BG-->>W: saved true
    end
```

*Bridge ping, then silent token push from the signed-in web app. The renewal window is decided in `web/src/lib/extensionBridge.ts` (`needsRenewal`).*

---

## 8. Release

Two build targets with different extension ids (`extension/wxt.config.ts`):

| Target | Command | Extension ID | Manifest `key` |
| --- | --- | --- | --- |
| Development, unpacked | `npm run build` (`wxt build`) | `plkniphjimejobodnkckdjndalimcicp` | RSA public key present (the private half is kept outside the repo) |
| Chrome Web Store | `npm run zip:store` (`STORE_BUILD=1 wxt zip`) | `flinemhgajjplodcfjnplecffnilcnoi` | omitted when `STORE_BUILD` is set |

```mermaid
flowchart TD
    B["Build"] --> C{"Target"}
    C -->|"unpacked"| D["npm run build"]
    C -->|"store"| S["npm run zip:store with STORE_BUILD=1"]
    D --> K["wxt.config.ts embeds public key"]
    K --> P["pinned id plkniphj..."]
    S --> O["key omitted"]
    O --> Z[".output store zip"]
    Z --> U["upload to Chrome Web Store"]
    U --> I["store assigns id flinemhg..."]
```

*`STORE_BUILD=1` drops the manifest key so the store signs the package; local builds keep a pinned key.*

`extension/scripts/verify.mjs` checks an installed build against `SHA256SUMS`. CI (`.github/workflows/ci.yml`) runs typecheck, tests and build on every pull request.

### 8.1 Tests

`npm test` runs `tsx --test tests/*.test.ts`. Suites in `extension/tests/` include `bridge` (origin and rate limit), `connect` (manifest description length and pairing), `autofill-coverage`, `platforms`, `forms` and `ats` (extractors and form fills against HTML fixtures in `tests/fixtures/`), `policy` (permissions and CSP against store policy), `mode`, `providers` and `local-server` (mode routing, BYOK request builders, and a real-HTTP stub of the self-host server), plus `answers`, `employment`, `jobscan`, `report` and `resumes`.
