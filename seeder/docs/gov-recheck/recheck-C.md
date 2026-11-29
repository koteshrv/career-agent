# Government source recheck (C) - 2026-11-18

Research only. No provider code was written and nothing was committed.
Open = application window still open today (2026-11-18) with a closing date seen in the listing.

## Verdicts (sorted by confirmed open-notice count)

| # | Source | Listing URL | Robots (RFC 9309) | Terms | Access method | Open today | Closing date in listing | Direct notice link | Verdict | Priority |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | UPPSC | https://uppsc.up.nic.in/CandidatePages/Notifications.aspx | 404, crawling allowed | Disclaimer.aspx fetched, no automated-access ban | Static ASPX table (curl). Homepage is AngularJS, so do not use it | 2 (A-5/E-1/2026 closes 04/12/2026; A-4/E-1/2026 closes 26/11/2026) | Yes | Yes, View_Advertisement.aspx?ID=751 and ?ID=307 | BUILD | 1 |
| 2 | Kerala PSC | https://www.keralapsc.gov.in/notifications | 200; `User-agent: *` disallows /core/, /profiles/, /admin/, /search/, /user/* only. /notifications not disallowed | /terms-and-condition and /disclaimer fetched, no automated-access ban | Static HTML table (curl) | 2 (gazette CAT 175-192/2026 closes 16-12-2026; CAT 162-173/2026 closes 02-12-2026) | Yes, Last date column | Yes, /extra-ordinary-gazette-date-16112026 | BUILD | 2 |
| 3 | NTPC | https://careers.ntpc.co.in/recruitment/ | 404, crawling allowed | Not located in listing HTML, not checked | Static HTML (curl), 1 MB, structured "Application Start dt / End dt" fields | 2 (Advt 16/26 ends 20-11-2026; Advt 17/26 ends 27-11-2026) | Yes | No public per-notice link found. Apply button goes to login.php (login-gated, not followed) | HOLD: BUILD only after a public notice link is confirmed | 3 |
| 4 | BHEL | https://careers.bhel.in/index.jsp (meta refresh from /) | 404 on two attempts, crawling allowed | Not located, not checked | Static HTML (curl) | 1 probable (Artisan Recruitment 2027, Detailed AD PDF). Closing date not in HTML | No | PDF link present (ar_2027/Artisan_Detailed AD.pdf) | SKIP: closing date only in PDF | 4 |
| 5 | ONGC | https://ongcindia.com/web/eng/career/recruitment-notice | 200; `Disallow:` empty, all allowed | Not located, not checked | Static HTML (curl), 466 KB, 950 links | Unknown. 2 posted recently (2 Nov 2026 apprentices FY 2026-27; 16 Oct 2026 consultants, Well Services) | No, listing has posting dates only | Yes (PDFs) | SKIP: closing date only in PDF | 5 |
| 6 | GAIL | https://www.gailonline.com/Vacancies.html | www 404, crawling allowed | Not located, not checked | Static HTML (curl) lists currentOpnning PDFs, mixed with old ones | Unknown. Recent: CGM-Law 03-11-2026, Khera ads 27-10-2026 | No | Yes (PDFs) | SKIP: source conflict and no closing dates | 6 |
| 7 | NHPC | https://www.nhpcindia.com/welcome/job | 404, crawling allowed | /welcome/page/348 fetched, no automated-access ban | Static HTML (curl), English and Hindi | Unknown. Recent: 10-11-2026 Industrial Trainee CS and CA/CMA notices; 09-11-2026 walk-in MO | No, posting dates only | Yes (PDFs) | SKIP: closing date only in PDF | 7 |
| 8 | Coal India | https://www.coalindia.in/career-cil/jobs-coal-india/ | www 404, crawling allowed. Apex coalindia.in does not resolve from this sandbox | Not located, not checked | Static HTML (curl), 219 KB | 0 confirmed. 1 recent (02.11.2026, BCCL advisor) | No | Yes (per-notice pages, closing date not in listing) | SKIP | 8 |
| 9 | HPSC | https://hpsc.gov.in/en-us/Instructions | 200; `User-agent: *` disallows /Portals/, /images/, /js/, /App_*. Advertisement PDFs live under /Portals/0/, so they are disallowed. /en-us/Instructions is allowed | Not checked | Static HTML table (curl) | 0 (all 2026 advertisements marked "Advertisement Closed" or are announcements) | No closing column | PDFs are robots-disallowed | SKIP | 9 |
| 10 | HPCL | https://www.hindustanpetroleum.com/job-openings | 200; `User-agent: *` Allow: /. Content-Signal search=yes, ai-train=no, use=reference | /pages/WebPolicy fetched, no automated-access ban | Browser needed: static HTML shows "Loading...". Rendered with headless Playwright | 0 (7 items rendered, all July-August 2026 and closed) | No | Not verified | SKIP | 10 |
| 11 | SAIL | https://sailcareers.com/ | 500 on two attempts. Under RFC 9309 a 5xx is treated as disallowed | Not checked | Static HTML (homepage 200) | Unknown | - | - | SKIP: robots 5xx. Retest later | 11 |
| 12 | UKPSC | https://ukpsc.gov.in/ | Unreachable. DNS fails in curl and Playwright (ERR_NAME_NOT_RESOLVED). Treated as disallowed | Not checked | - | Unknown | - | - | SKIP: unreachable. Retest later | 12 |

## Samples saved (BUILD sources only)

- keralapsc-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing)
- uppsc-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing)

## Notes

- Date noise: the UPPSC homepage "Visible upto" dates (for example 20/11/2026) are display dates, not application closing dates. Do not count them as open. The Notifications.aspx table is the correct source.
- GAIL: curl on https://www.gailonline.com/Vacancies.html returned GAIL's own page (200). A headless browser visit to the same URL redirected to https://iocl.com/latest-job-opening, which is IndianOil. This needs a manual check before any GAIL work. The IOCL page is out of scope, but it lists a travel claim closing 30/11/2026 that is not an application window.
- Existing providers that overlap, so do not duplicate: hal.mjs, isro.mjs, cdac.mjs, ssc-notices.mjs, bel-notices.mjs, bpcl.mjs, rpsc.mjs, bpsc.mjs, tnpsc.mjs, csir-notices.mjs, nabard.mjs, employmentnews.mjs, sbi-notices.mjs, ibps-notices.mjs, _india-gov.mjs. No provider exists for UPPSC, Kerala PSC, HPSC, UKPSC, Coal India, BHEL, SAIL, ONGC, NTPC, HPCL, NHPC or GAIL. Note that a UPSC provider was not found either (upsc-sample.html exists in gov-recheck from another pass).
- Terms: no source had an explicit ban on automated access in the pages checked. Terms for NTPC, Coal India, ONGC, BHEL, GAIL and SAIL were not located in the listing HTML and were not checked.
- Browser use: Playwright used for HPCL (JS render) and GAIL (redirect check) and UKPSC (DNS check). Normal headless only. No stealth, captcha, or logins.
- Pacing: one request at a time with 2-second gaps.
- Nothing was built, committed, or changed in provider code.

## Priority for building (by confirmed open-notice count)

1. UPPSC (2 open, static, BUILD)
2. Kerala PSC (2 open, static, BUILD)
3. NTPC (2 open, but no public notice link; HOLD until confirmed)
4. Remaining sources have 0 confirmed open notices or closing dates only in PDFs.
