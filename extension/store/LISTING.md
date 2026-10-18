# Chrome Web Store listing

Copy for the Developer Dashboard, version 1.0.3 (store item ID flinemhgajjplodcfjnplecffnilcnoi). Keep it in step with `wxt.config.ts` and the code: the review checks
the disclosures below against what the extension actually does.

## Store listing

**Name** (from the manifest, 44 of 75 chars)

    CareerAgent – Job Application Autofill & Tracker

**Summary** (the manifest description, 131 of 132 chars)

    Fill job applications in one click on Greenhouse, Lever, Ashby and Workday. AI drafts the tricky answers. Save and track every job.

**Category:** Workflow & Planning (Productivity group)

**Language:** English

**Description**

    CareerAgent fills in job application forms from a profile you keep in the extension, saves jobs from LinkedIn and Naukri, and tracks the applications you send.

    AUTOFILL
    • Greenhouse (including Greenhouse forms embedded on company career sites), Lever, Ashby and Workday: an Autofill panel appears on the application page.
    • Other application forms, such as Keka, Zoho Recruit, SmartRecruiters, Freshteam and Workable: click the CareerAgent toolbar button and choose Autofill, or press Alt+Shift+F.
    • Fills your name, email, phone, location, LinkedIn, GitHub and portfolio links, work authorization, current company and total experience, and attaches your resume PDF.
    • Fills the fields Indian employers ask for: current and expected CTC in LPA and notice period in days.
    • Remembers the answers you type on one form and offers them for the same question on the next.
    • Shows what it filled and which required fields are still empty, so you can check the form.
    • It never clicks Submit. You review the form and submit it yourself.

    SAVE AND TRACK
    • A "Save to CareerAgent" button on LinkedIn and Naukri job pages adds the posting to your pipeline.
    • When Greenhouse, Lever, Ashby or Workday confirms your application, the job is marked Applied, and the toolbar badge reminds you when a follow-up is due.
    • Your pipeline and profile sync with the careeragent.fyi dashboard open in the same browser.

    AI HELP
    • Sign in with your CareerAgent account to have unusual form questions matched to your profile and to draft answers to open questions such as "Why do you want to work here?". Each AI request uses a small part of your account's monthly AI credits, and free accounts include some every month.

    FREE
    The extension is free with a CareerAgent account and contains no payments. Autofill and tracking work without signing in. Paid plans with more AI credits are available on careeragent.fyi.

    PRIVACY
    Your profile, resumes, saved answers and pipeline are stored in your browser. Your profile values are never sent for AI matching: only the form's question labels and options are. Anonymous stats are off unless you turn them on in Settings.

**Screenshots** (1280×800, 24-bit PNG, no alpha), in this order. Each is a captured screen of the 1.0.2 build on fixture
pages with fictional employers and a fictional profile (Alex Rivera, alex@example.com, +1 555 010 0142):

1. `screenshot-1-one-click-autofill-1280x800.png`: Fill job applications in one click (Greenhouse-style form, filled, panel with "11 filled")
2. `screenshot-2-india-fields-1280x800.png`: Fills the fields Indian employers ask for (profile CTC and notice beside the filled form fields)
3. `screenshot-3-ai-draft-answers-1280x800.png`: Draft answers to open questions with AI (draft dialog, Draft with AI button)
4. `screenshot-4-other-forms-1280x800.png`: Works on other application forms too (a careers page filled from the toolbar popup)
5. `screenshot-5-track-applications-1280x800.png`: Track every job you save and apply to (careeragent.fyi pipeline and the popup)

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
| `storage` | Keeps the user's profile, saved answers, resumes, job pipeline, settings and CareerAgent sign-in token on the device in chrome.storage.local, so forms can be filled and applications tracked. |
| `unlimitedStorage` | Resumes are stored as PDFs (up to 5 MB each, several allowed) so autofill can attach them to application forms; a few of them pass the default 10 MB local storage quota. |
| `activeTab` | When the user clicks the toolbar button or presses Alt+Shift+F on an application form outside the four listed ATS hosts (for example Keka, Zoho Recruit, SmartRecruiters, Freshteam, Workable or a company's own careers page), it gives temporary access to that one tab so the extension can read the posting's title and company and fill the form. The popup also reads that tab's URL and title to show which job is open. No access to any other tab or site. |
| `scripting` | Injects the extension's own packaged autofill script (content-scripts/content.js) into the tab granted by activeTab, on that click only. No code is fetched or built at runtime. |
| Host `*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.ashbyhq.com/*`, `*://*.myworkdayjobs.com/*` | The autofill content script runs on these applicant tracking systems' job pages (and in Greenhouse forms embedded as iframes on company career sites) to show the Autofill panel, fill the form, add the draft-answer button beside open questions, and mark the job Applied once the site confirms the submission. |
| Host `https://api.careeragent.fyi/*` | The CareerAgent API, called only with the user's sign-in: AI matching of form questions to profile fields and AI answer drafts; and, only if the user turns on anonymous stats, the stats calls. |
| Content script `https://www.linkedin.com/jobs/*`, `https://www.naukri.com/job-listings-*` | Adds the "Save to CareerAgent" button next to Apply/Save on a single job page and, when the user clicks it, reads that page's job title, company and description to save the job to the local pipeline. Nothing is clicked, scrolled or fetched on the user's behalf. |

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
| Signed in, user clicks Draft beside a question | `POST /v1/ai/draft-answer`: the question text, the job title, company and up to 1,500 characters of the job description, with the token. The API returns the draft, which the user can insert into the field. |
| Anonymous stats turned on (off by default), user saves a job or an ATS confirms an application | `POST /v1/telemetry/funnel`: the posting URL and SAVED or APPLIED. No token, no profile. |
| Anonymous stats turned on, user opens a job in the popup | `GET /v1/intelligence/company/<slug>`: the company name as a URL slug. |

Not sent to CareerAgent's servers: the profile, resumes, saved answers, pipeline. The sign-in token arrives from the
signed-in careeragent.fyi page; the extension makes no login request. The profile and pipeline are shared with the
careeragent.fyi dashboard open in the same browser (over `externally_connectable`), and are typed into the application
form the user is on, which the user then submits to that employer.

**What user data do you collect?** Tick:

- **Personally identifiable information**: name, email, phone, location and links in the profile, handled by the extension to fill forms and shared with the user's careeragent.fyi dashboard. (Not sent to the API by the extension; ticked because the extension handles it and passes it to CareerAgent's own site.)
- **Health information**: only if the user enters an EEO disability answer, stored on the device and filled into forms. Never sent for AI matching. Tick it to stay on the safe side, or leave it if the privacy policy says the profile never leaves the browser.
- **Authentication information**: the CareerAgent `cae_` sign-in token, stored on the device and sent as the bearer token to api.careeragent.fyi.
- **Web history**: with anonymous stats on, the URL of a job posting the user saved or applied to.
- **User activity**: with anonymous stats on, the saved/applied event for that posting.
- **Website content**: form field labels and options, question text, and job title, company and description excerpt from the application page.

Leave unticked: Financial and payment information (no payments; the CTC figure is profile data, covered above),
Personal communications, Location (no GPS or IP-derived location).

**Certifications** (tick all three):

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** https://careeragent.fyi/privacy

It must describe the same data: the AI calls above, the opt-in stats, and that the profile and resumes stay in the browser.
