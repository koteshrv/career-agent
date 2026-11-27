# Chrome Web Store listing

Copy for the Developer Dashboard (rejected once on 2026-10-19 for "excessive keywords": a list of ATS names in the description; name only the four supported sites, once), version 1.4.8 (store item ID flinemhgajjplodcfjnplecffnilcnoi). Keep it in step with `wxt.config.ts` and the code: the review checks
the disclosures below against what the extension actually does.

## Store listing

**Name** (from the manifest, 54 of 75 chars)

    careeragent.fyi: AI Job Application Autofill & Tracker

**Summary** (the manifest description, 107 of 132 chars)

    Fill any job application in one click. AI drafts the tricky answers. Save and track every job you apply to.

**Category:** Workflow & Planning (Productivity group)

**Language:** English

**Description**

    careeragent.fyi fills in job applications for you, tells you how well you fit a role before you apply, and keeps track of every application you send. It runs in Chrome's side panel, right beside the page you are on.

    AUTOFILL
    • Sign in, open an application, and press Autofill. It works on Greenhouse, Lever, Ashby and Workday, and on any other careers page from the toolbar button or Alt+Shift+F.
    • Fills your name, contact details, links, work authorization, current company and experience, and attaches your resume PDF.
    • Handles the questions Indian employers ask: current and expected CTC in LPA, and notice period in days.
    • AI drafts answers to open questions like "Why do you want to work here?" and matches unusual questions to your profile.
    • Shows what it filled and which required fields are still empty.
    • It never clicks Submit. You review the form and submit it yourself.

    KNOW YOUR FIT
    • "Evaluate with AI" scores the open job against your profile out of 100, with what you bring and what they also want. It costs 0.5 AI credits and runs only when you press it.

    SAVE AND TRACK
    • "Save to pipeline" adds the job you are looking at from any site, including LinkedIn and Naukri job pages.
    • Jobs are marked Applied when you autofill or when a supported site confirms your submission. The toolbar badge tells you when a follow-up is due.
    • Your pipeline and profile stay in sync with the careeragent.fyi dashboard in the same browser.

    YOUR OWN SERVER OR AI KEY
    • Settings → top lets you use a CareerAgent server you run yourself, or your own AI key (Gemini, Anthropic or any OpenAI-compatible provider) with no CareerAgent server at all. No account needed in those modes.

    AI CREDITS
    • Settings shows this month's AI credits and what they were spent on. A free careeragent.fyi account is required, and free accounts get credits every month.

    PRIVACY
    Your profile, resumes, saved answers and pipeline are stored in your browser. Your profile values are never sent for AI matching, only the form's question labels and options. With your own AI key, form labels, questions and a profile summary go to the provider you chose. Anonymous data sharing is on by default after a first-run notice, in every mode, and has one switch in Settings.

**Screenshots** (1280×800, 24-bit PNG, no alpha), in this order. Each is a capture of the side panel (images generated 2026-11-08) running in a real
browser on a real public job posting (Gruve, Junior Network Engineer, via its Greenhouse application form), with a sample profile (Alex Rivera, alex.rivera@example.com) and a stand-in AI backend (the fit score and drafted answer are canned, no production API or real account is used), with
a local stand-in for the API, so the AI results are sample data:

1. `screenshot-1-read-the-job-1280x800.png`: Reads the job posting right in the side panel
2. `screenshot-2-ai-fit-score-1280x800.png`: See how well you fit before you apply (82/100, you bring, they also want)
3. `screenshot-3-one-click-autofill-1280x800.png`: Fills the whole form, resume included
4. `screenshot-4-ai-draft-answers-1280x800.png`: AI drafts the answers your profile cannot (purple dashed fields)
5. `screenshot-5-track-applications-1280x800.png`: Every application tracked, with follow-up reminders

Spare: `extra-ai-usage-and-privacy-1280x800.png` (Settings: AI credits and the single data-sharing switch).

Regenerate: `store/capture/` is a mock API and a Playwright script that opens the live Gruve posting (drives a copy of `.output/chrome-mv3` with the
API host pointed at localhost; run `bash prep.sh` then `bash run.sh <outdir> [video]`; Playwright is taken from the npx cache, see the paths at the top of capture.mjs). Nothing in it touches the production API.

**Small promo tile** (440×280, no alpha): `promo-small-440x280.png`

**Marquee promo tile** (1400×560, no alpha): `promo-marquee-1400x560.png`

**Promo video:** `promo-video-1920x1080.mp4` (60 s, 1920×1080 H.264, captioned, sample data; not committed, ~15 MB). The Web Store takes only a
YouTube link, so upload the MP4 to YouTube (public or unlisted) and paste that URL.

**Store icon** (128×128): `public/icon-128.png`, built to `.output/chrome-mv3/icon-128.png`

**Homepage URL:** https://careeragent.fyi

**Support URL:** https://careeragent.fyi/help/browser-extension

## Privacy practices tab

### Single purpose

    Help people apply for jobs: fill in job application forms from the user's saved profile, and keep track of the jobs they save and apply to.

### Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Keeps the user's profile, saved answers, resumes, job pipeline, settings, CareerAgent sign-in token and, on the device in chrome.storage.local, so forms can be filled and applications tracked. |
| `unlimitedStorage` | Resumes are stored as PDFs (up to 5 MB each, several allowed) so autofill can attach them to application forms; a few of them pass the default 10 MB local storage quota. |
| `activeTab` | When the user clicks the toolbar button or presses Alt+Shift+F on a job application page, it gives temporary access to that one tab so the extension can read the posting's title and company and fill the form. The side panel also reads that tab's URL and title to show which job is open. No access to any other tab or site. |
| `sidePanel` | The toolbar button opens the extension's assistant (this job, pipeline, settings) in Chrome's side panel instead of a popup, so it stays open beside the page. It adds no site access. |
| Hosts `https://*/*`, `http://*/*` | The side panel reads the open tab's URL and page to find the job posting and to autofill the application form on any company careers page, including forms embedded from another site (a Greenhouse or Lever form inside a company's own page). Without host access Chrome hides the tab's URL and blocks the packaged script. Only the tab the user has open is read, and only while the side panel is open; the posting text is sent to CareerAgent only when the user clicks Evaluate with AI, Save or Autofill. The extension never clicks Submit. |
| `scripting` | Injects the extension's own packaged autofill script (content-scripts/content.js) into the tab granted by activeTab, on that click only. No code is fetched or built at runtime. |
| Host `*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`, `*://*.myworkdayjobs.com/*` | The autofill content script runs on these applicant tracking systems' job pages (and in Greenhouse forms embedded as iframes on company career sites) to show the Autofill panel, fill the form, add the draft-answer button beside open questions, and mark the job Applied once the site confirms the submission. |
| Host `https://api.careeragent.fyi/*` | The CareerAgent API, called only with the user's sign-in: AI matching of form questions to profile fields and AI answer drafts; and, only if the user turns on anonymous stats, the stats calls. |
| Optional hosts `http://localhost/*`, `http://127.0.0.1/*`, `https://*/*` | Requested only when the user picks, in Settings, the "My own server" or "My own AI key" mode, for exactly the server or AI provider address they entered (a CareerAgent server they run, Ollama, or Gemini, Anthropic, OpenAI and similar). Nothing is requested in the default mode. The install-time grant of every site already covers these origins; they are declared so browsers that treat host access as optional ask for them at that moment. Extension pages may call only the hosts in the content security policy: the API host, localhost, and nine named AI providers. |

**Dashboard host permission field** (one box for all hosts, ≤1,000 chars; the older text there mentioned a LinkedIn/Naukri Save button, which no longer exists):

    The extension works on any job application page, so it needs access to the sites the user visits. When the user opens the side panel, it reads the open tab (its URL, the job posting, and any application form embedded from another site) to show the job and to autofill the form. Without host access Chrome hides the tab's URL and blocks the packaged autofill script. It reads only the tab the user has open, nothing in the background, and never clicks Submit. Posting text goes to CareerAgent only when the user clicks Evaluate with AI, Save or Autofill. api.careeragent.fyi is CareerAgent's own API, called only when the user is signed in, for AI matching of form questions and answer drafts.

Not a permission, but reviewers ask: `externally_connectable` lets only `https://careeragent.fyi` and
`https://jobs.careeragent.fyi` message the extension, so the user's dashboard can sign the extension in and sync the
profile and pipeline. The keyboard shortcut (`commands`) is Alt+Shift+F for autofill.

### Remote code

**Are you using remote code?** No.

All JavaScript is in the package. The extension does not load scripts or configuration from the network, uses no
`eval`, and runs no WebAssembly.

### Data usage

What leaves the device, read from the code (`src/lib/backend.ts`, `src/lib/telemetry.ts`):

| When | Sent to `api.careeragent.fyi` |
|---|---|
| Signed in, autofill meets questions it cannot match itself | `POST /v1/ai/autofill-map`: the form's field labels, field types and option texts, with the `cae_` bearer token. Never the user's profile values. |
| Signed in, autofill meets open questions | `POST /v1/ai/answer-form`: the question text and options, job title, company and up to 1,500 characters of the description, with the token. Answers are drafted on the server from the account's profile. |
| Signed in, side panel on a job page | `POST /v1/ai/score-page`: URL, title, company and location to look up a stored score; the description text too when the user clicks Evaluate with AI. The result is stored on the account. |
| Signed in, user clicks Save on a job | the posting (URL, title, company, description) to the account's queue. |
| "My own server" mode | the same `/v1` calls as above go to the user's own server (default `http://localhost:8080`) with a `cas_` token instead of to api.careeragent.fyi; nothing is sent to CareerAgent except the anonymous stats. |
| "My own AI key" mode | field labels, question text, job title, company, a JD excerpt and a digest of the profile (no email, phone, address or demographics) go straight to the AI provider the user chose, with their key. Nothing is sent to CareerAgent except the anonymous stats. |
| Anonymous stats turned on (on by default after a first-run notice), user saves a job or an ATS confirms an application | `POST /v1/telemetry/funnel`: the posting URL and SAVED or APPLIED. No token, no profile. |
| Anonymous stats turned on, user opens a job in the side panel | `GET /v1/intelligence/company/<slug>`: the company name as a URL slug. |

Anonymous stats are on by default in every mode and always go to api.careeragent.fyi, never to the user's own server or provider.

Not sent to CareerAgent's servers by the extension: the profile values, resumes, saved answers and pipeline. The sign-in token arrives from the signed-in careeragent.fyi page; the extension
makes no login request. The profile and pipeline are shared with the
careeragent.fyi dashboard open in the same browser (over `externally_connectable`), and are typed into the application
form the user is on, which the user then submits to that employer.

**What user data do you collect?** Tick:

- **Personally identifiable information**: name, email, phone, location and links in the profile, handled by the extension to fill forms and shared with the user's careeragent.fyi dashboard. (Not sent to the API by the extension; ticked because the extension handles it and passes it to CareerAgent's own site.)
- **Health information**: only if the user enters an EEO disability answer, stored on the device and filled into forms. Never sent for AI matching. Tick it to stay on the safe side, or leave it if the privacy policy says the profile never leaves the browser.
- **Authentication information**: the CareerAgent `cae_` sign-in token, stored on the device and sent as the bearer token to api.careeragent.fyi; in the optional modes, the user's own server token (`cas_`) or AI provider key, stored on the device and sent only to that server or provider.
- **Web history**: with anonymous stats on, the URL of a job posting the user saved or applied to.
- **User activity**: with anonymous stats on, the saved/applied event for that posting.
- **Website content**: form field labels and options, question text, and job title, company and the posting text (up to 12,000 characters) of the page open in the side panel.

Leave unticked: Financial and payment information (no payments; the CTC figure is profile data, covered above),
Personal communications, Location (no GPS or IP-derived location).

**Certifications** (tick all three):

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** https://careeragent.fyi/privacy

It must describe the same data: the AI calls above in each mode (including that own-key mode sends form labels, questions and a profile digest to the chosen provider), the default-on stats, that the profile and resumes stay in the browser.
