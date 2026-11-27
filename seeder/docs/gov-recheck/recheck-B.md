# Government job source recheck (B) - 2026-11-18

Scope: IndiaPost, RRB, PowerGrid, MPSC, MPPSC, OSSC, OPSC. Read-only research, no code changes.
Method: robots.txt per RFC 9309 (curl first, Playwright when curl could not read). Terms read where reachable. No logins, no captcha solving, no stealth. One page at a time with 2s+ gaps.

## Verdict summary

| Source | Verdict | Reason |
|---|---|---|
| PowerGrid | BUILD | robots allows listing path; terms have no automated-access ban; static HTML table with closing dates and direct PDF/apply links |
| IndiaPost | SKIP | Notice PDFs gated behind a CAPTCHA dialog ("Verify to view document") |
| RRB (CEN/notices) | SKIP | rrbcdg.gov.in and regional hosts fail TLS hostname check; rrb.indianrailways.gov.in returns a WAF "Request Rejected" page to both curl and the browser |
| MPSC | SKIP | Notice data is loaded only from /web/api/ (disallowed by robots.txt) |
| MPPSC | SKIP | robots.txt: `User-agent: *` / `Disallow: /` (disallows everything) |
| OSSC | SKIP | Notices are ASP.NET postback links (no direct PDF URLs); direct deep links redirect to an error page; terms restrict database use |
| OPSC | SKIP | Same as OSSC: postback-only PDFs, deep links redirect; same terms wording |

## Per-source detail

### IndiaPost (indiapost.gov.in)
- robots: `https://www.indiapost.gov.in/robots.txt` HTTP 200. Rules: `User-agent: *`, `Allow: /`, `Disallow: /api/`. Bare domain 301 to www. `/vacancies/recruitments` is not disallowed.
- terms: `/website-policy?tab=terms` (browser). "Terms & Condition": no robot/crawl/automation restriction found.
- listing: `https://www.indiapost.gov.in/vacancies/recruitments` (Next.js, HTML rendered). 18 items across 2 pages (English and Hindi versions of about 9 notices). Latest 11-11-2026. Closing dates not in the listing (only in some titles).
- data: static HTML cards (`dl` with Title/Published/Type-Size). Sample not saved (SKIP).
- notice link: "View" button opens dialog "Verify to view document" with a CAPTCHA input. Not solved. Notice PDFs are blocked for a normal browser.
- open notices seen: not determinable without passing the CAPTCHA.
- verdict: SKIP, blocked by CAPTCHA on document access.

### RRB (Railway Recruitment Boards)
- rrbcdg.gov.in / www.rrbcdg.gov.in: DNS resolves (203.176.113.43), TLS fails hostname validation (curl error 60). Robots not readable. Unreachable, treated as disallowed.
- rrb.indianrailways.gov.in: `/robots.txt` returns HTTP 200 with a "Request Rejected" WAF page (support ID present, not robots content). Browser (Playwright) also gets "Request Rejected" on the same URL. Robots not readable, treated as disallowed. Terms not reached.
- regional sites (rrbmumbai, rrbchennai, rrbranchi, rrbsecunderabad, rrbald, rrbkolkata, rrbguwahati): curl timeouts or TLS hostname mismatch; browser gets ERR_CERT_COMMON_NAME_INVALID on rrbmumbai.gov.in. Not bypassed.
- open notices seen: 0 (no readable page).
- verdict: SKIP.

### PowerGrid (powergrid.in)
- robots: curl to powergrid.in timed out (no response). Browser fetch of `https://www.powergrid.in/robots.txt` loaded (Drupal default file). `User-agent: *` Disallow list: /core/, /profiles/, /admin/, /comment/reply/, /filter/tips, /node/add/, /search/, /user/register, /user/password, /user/login, /user/logout, /media/oembed, plus README and index.php variants. No rule covers `/en/job-opportunities1` or `/en/job-opportunities/*`. Allowed.
- terms: `https://www.powergrid.in/en/terms-conditions` (Terms & Conditions, browser). No robot/crawl/automation restriction found. Also footer "Terms of Use" maps to this page.
- listing: `https://www.powergrid.in/en/job-opportunities1` (browser). Table with 37 rows: Sr.No, Title, Application Window. Application window format `DD-MM-YYYY to DD-MM-YYYY` or `Closed`.
- data: static HTML table (`table tbody tr`), with a detail link per row (`/en/job-opportunities/<slug>`). Detail page has `Detailed Advertisement` PDF (e.g. `https://www.powergrid.in/sites/default/files/job_opportunities_document/DetailedAdvtTraineeEngineerthruGATE2026.pdf`) and apply link to `https://careers.powergrid.in/recruitment-nextgen/h/login.aspx` (login required; not used).
- open notices seen (as of 2026-11-18): 3 of 37
  - Row 1: Trainee Engineer (Electronics), PowerTEL, GATE 2026, Advt CC/04/2026. Window 13-11-2026 to 27-11-2026.
  - Row 2: Engineer Trainees-2027, GATE 2027, Advt CC/03/2026. Window 02-09-2026 to 30-04-2027.
  - Row 7: Engineer Trainees-2026, GATE 2026, Advt CC/04/2025. Window 03-11-2026 to 18-11-2026 (closes today).
- closing dates: yes (listing). Direct notice link: yes (PDF). Apply link: login portal.
- sample: powergrid-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing) (browser-rendered DOM, outerHTML).
- verdict: BUILD. Notes: detail page needed for PDF; apply goes to a login portal (out of scope).

### MPSC (mpsc.gov.in)
- robots: HTTP 200. `User-agent: *`; `Disallow: /mpscadmin/`; `Disallow: /web/api/`; `Allow: /`.
- terms: not read (SKIP reached first).
- listing: `https://mpsc.gov.in/home` is a React SPA. Browser resource log shows the notice data comes from `/web/api/v1/home`, `/web/api/v1/getallcontent`, `/web/api/v1/downloadFileImage/english/<id>`. All disallowed. The `/adv_notification/8` route is the same SPA. Plain HTML notice pages do not exist (raw HTML is an empty shell).
- open notices seen: Advt. 017/2026 (Group-C Combined Preliminary 2026), Advt. 022/2026 (Assistant Legal, Group B) on the home page. Closing dates not readable without the API.
- verdict: SKIP, the only data path is disallowed (/web/api/).

### MPPSC (mppsc.mp.gov.in)
- robots: HTTP 200, quoted exactly:
  ```
  User-agent: *
  Disallow: /
  ```
- Disallows all paths for all agents. Listing not fetched.
- terms: not read.
- verdict: SKIP (robots disallow-all).

### OSSC (ossc.gov.in)
- robots: `https://ossc.gov.in/robots.txt` and `https://www.ossc.gov.in/robots.txt` both HTTP 404 (RFC 9309: crawling allowed).
- terms: "Usage Terms & Conditions" (`Pages/View_Content.aspx?id=wmpm...`, browser). No explicit robot/crawl/automation ban. Restriction: user shall not "copy, reproduce, ... enter into a database, ... exploit" any content except for personal non-commercial download.
- listing: Advertisements page (`Public/Pages/View_Content.aspx?id=MeNG...`) reached by clicking the homepage link in the browser. Deep links redirect to the homepage (curl and browser) with a server-side error redirect (`StartPage.aspx?aspxerrorpath=`). Listing: 11 advertisements, latest 28 Jul 2026. "View Pdf" buttons are `javascript:__doPostBack(...)`, so no direct PDF URLs. Session/ViewState needed.
- closing dates: none in listing.
- open notices seen: 0 confirmed open (latest advertisement 28 Jul 2026, no closing dates shown).
- sample: ossc-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing) was NOT saved (see notes below).
- verdict: SKIP. Postback-only notice access, deep links refused, and terms restrict database use. Revisit only if a non-postback notice URL is found.

### OPSC (opsc.gov.in)
- robots: `https://opsc.gov.in/robots.txt` and `https://www.opsc.gov.in/robots.txt` both HTTP 404 (crawling allowed).
- terms: "Usage Terms & Conditions" (browser). Same wording as OSSC: no explicit automated-access ban; no copying/database/exploit except personal non-commercial download.
- listing: homepage has a "recent notices" ticker (12-16 Nov 2026 items, e.g. Advt. 07, 09, 10, 13 of 2026-27) and the Advertisements page (via homepage click in browser) lists 10 items dated 09 Sep - 06 Nov 2026 (e.g. Advt. 14 and 15 of 2026-27). "View Pdf" is `javascript:__doPostBack(...)`. Deep links redirect (same as OSSC).
- closing dates: none in listing.
- open notices seen: not determinable from listing (recent advertisements exist; windows not shown).
- verdict: SKIP, same reason as OSSC.

## Notes
- Only one sample saved (PowerGrid). IndiaPost, OSSC and OPSC samples were not saved because those sources are SKIP.
- Other agents' files in this directory (recheck-A.md, recheck-C.md and other *-sample files) were not touched.
- Possible follow-ups: (a) OSSC/OPSC postback-based notice retrieval would need a WebForms flow and is not recommended without a documented API; (b) IndiaPost would need the CAPTCHA step, which is out of bounds; (c) RRB needs a working CEN page on a host that passes TLS and is not WAF-blocked.
