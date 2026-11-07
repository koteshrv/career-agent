# Chrome Web Store listing

Copy for the Developer Dashboard (rejected once on 2026-10-19 for "excessive keywords": a list of ATS names in the description; name only the four supported sites, once), version 1.1.0 (store item ID flinemhgajjplodcfjnplecffnilcnoi). Keep it in step with `wxt.config.ts` and the code: the review checks
the disclosures below against what the extension actually does.

## Store listing

**Name** (from the manifest, 44 of 75 chars)

    CareerAgent – Job Application Autofill & Tracker

**Summary** (the manifest description, 131 of 132 chars)

    Fill job applications in one click on Greenhouse, Lever, Ashby and Workday. AI drafts the tricky answers. Save and track every job.

**Category:** Workflow & Planning (Productivity group)

**Language:** English

**Description**

    CareerAgent fills in job application forms from a profile you keep in the extension, saves the jobs you find, and tracks the applications you send.

    AUTOFILL
    • On Greenhouse, Lever, Ashby and Workday application pages, an Autofill panel fills the form in one click.
    • On other application forms and company career pages, click the CareerAgent toolbar button or press Alt+Shift+F.
    • Fills your name, contact details, profile links, work authorization, current company and experience, and attaches your resume PDF.
    • Fills the fields Indian employers ask for: current and expected CTC in LPA and notice period in days.
    • Remembers the answers you type on one form and offers them for the same question on the next.
    • Shows what it filled and which required fields are still empty, so you can check the form.
    • It never clicks Submit. You review the form and submit it yourself.

    SAVE AND TRACK
    • "Save to pipeline" in the side panel on LinkedIn and Naukri job pages adds the posting to your pipeline.
    • When a supported application site confirms your application, the job is marked Applied, and the toolbar badge reminds you when a follow-up is due.
    • Your pipeline and profile sync with the careeragent.fyi dashboard open in the same browser.

    AI HELP
    • Sign in with your CareerAgent account to have unusual form questions matched to your profile and to draft answers to open questions such as "Why do you want to work here?". Each AI request uses a small part of your account's monthly AI credits, and free accounts include some every month.

    FREE
    The extension is free with a CareerAgent account and contains no payments. Autofill and tracking work without signing in. Paid plans with more AI credits are available on careeragent.fyi.

    PRIVACY
    Your profile, resumes, saved answers and pipeline are stored in your browser. Your profile values are never sent for AI matching: only the form's question labels and options are. Anonymous stats are on by default after a first-run notice, and you can turn them off in Settings.

**Screenshots** (1280×800, 24-bit PNG, no alpha), in this order. Each is a captured screen of the 1.0.2 build on fixture
pages with fictional employers and a fictional profile (Alex Rivera, alex@example.com, +1 555 010 0142):

1. `screenshot-1-one-click-autofill-1280x800.png`: Fill job applications in one click (Greenhouse-style form, filled, panel with "11 filled")
2. `screenshot-2-india-fields-1280x800.png`: Fills the fields Indian employers ask for (profile CTC and notice beside the filled form fields)
3. `screenshot-3-ai-draft-answers-1280x800.png`: Draft answers to open questions with AI (draft dialog, Draft with AI button)
4. `screenshot-4-other-forms-1280x800.png`: Works on other application forms too (a careers page filled from the toolbar side panel)
5. `screenshot-5-track-applications-1280x800.png`: Track every job you save and apply to (careeragent.fyi pipeline and the side panel)

**Small promo tile** (440×280, no alpha): `promo-small-440x280.png`

**Marquee promo tile** (1400×560, no alpha): `promo-marquee-1400x560.png`

**Promo video:** a YouTube URL of the autofill demo (29.5 s, 1920×1080 H.264). The Web Store takes only a YouTube link,
so the MP4 is uploaded there first.

**Store icon** (128×128): `public/icon-128.png`, built to `.output/chrome-mv3/icon-128.png`

**Homepage URL:** https://careeragent.fyi

**Support URL:** https://careeragent.fyi/help/browser-extension

## Privacy practices tab

### Single purpose

    CareerAgent helps you apply for jobs: it fills in job application forms from your saved profile and keeps track of the jobs you save and apply to.

### Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Keeps the user's profile, saved answers, resumes, job pipeline, settings, CareerAgent sign-in token and, on the device in chrome.storage.local, so forms can be filled and applications tracked. |
| `unlimitedStorage` | Resumes are stored as PDFs (up to 5 MB each, several allowed) so autofill can attach them to application forms; a few of them pass the default 10 MB local storage quota. |
| `activeTab` | When the user clicks the toolbar button or presses Alt+Shift+F on an application form outside the four listed ATS hosts (another application form or a company's own careers page), it gives temporary access to that one tab so the extension can read the posting's title and company and fill the form. The side panel also reads that tab's URL and title to show which job is open. No access to any other tab or site. |
| `sidePanel` | The toolbar button opens the extension's assistant (this job, pipeline, settings) in Chrome's side panel instead of a popup, so it stays open beside the page. It adds no site access. |
| Hosts `https://*/*`, `http://*/*` | The side panel reads the open tab's URL and page to find the job posting and to autofill the application form on any company careers page, including forms embedded from another site (a Greenhouse or Lever form inside a company's own page). Without host access Chrome hides the tab's URL and blocks the packaged script. Only the tab the user has open is read, and only while the side panel is open; the posting text is sent to CareerAgent only when the user clicks Evaluate with AI, Save or Autofill. The extension never clicks Submit. |
| `scripting` | Injects the extension's own packaged autofill script (content-scripts/content.js) into the tab granted by activeTab, on that click only. No code is fetched or built at runtime. |
| Host `*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`, `*://*.myworkdayjobs.com/*` | The autofill content script runs on these applicant tracking systems' job pages (and in Greenhouse forms embedded as iframes on company career sites) to show the Autofill panel, fill the form, add the draft-answer button beside open questions, and mark the job Applied once the site confirms the submission. |
| Host `https://api.careeragent.fyi/*` | The CareerAgent API, called only with the user's sign-in: AI matching of form questions to profile fields and AI answer drafts; and, only if the user turns on anonymous stats, the stats calls. |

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
| Anonymous stats turned on (on by default after a first-run notice), user saves a job or an ATS confirms an application | `POST /v1/telemetry/funnel`: the posting URL and SAVED or APPLIED. No token, no profile. |
| Anonymous stats turned on, user opens a job in the side panel | `GET /v1/intelligence/company/<slug>`: the company name as a URL slug. |

Not sent to CareerAgent's servers by the extension: the profile values, resumes, saved answers and pipeline. The sign-in token arrives from the signed-in careeragent.fyi page; the extension
makes no login request. The profile and pipeline are shared with the
careeragent.fyi dashboard open in the same browser (over `externally_connectable`), and are typed into the application
form the user is on, which the user then submits to that employer.

**What user data do you collect?** Tick:

- **Personally identifiable information**: name, email, phone, location and links in the profile, handled by the extension to fill forms and shared with the user's careeragent.fyi dashboard. (Not sent to the API by the extension; ticked because the extension handles it and passes it to CareerAgent's own site.)
- **Health information**: only if the user enters an EEO disability answer, stored on the device and filled into forms. Never sent for AI matching. Tick it to stay on the safe side, or leave it if the privacy policy says the profile never leaves the browser.
- **Authentication information**: the CareerAgent `cae_` sign-in token, stored on the device and sent as the bearer token to api.careeragent.fyi.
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

It must describe the same data: the AI calls above, the opt-in stats, that the profile and resumes stay in the browser.
