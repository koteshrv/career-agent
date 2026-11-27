# Government job source recheck (A) - 2026-11-18

Research only. No code changed, no commits. Checks used curl for robots.txt and HTTP status, then plain headless Playwright (no stealth, no logins, no captcha work) for pages curl could not read. Requests were one page at a time with gaps of at least 2 seconds.

Robots rule applied: a robots verdict counts only if the body really is a robots file (User-agent / Disallow / Allow / Sitemap lines). HTML pages, redirects to a homepage, bot-challenge pages and soft 404s are treated as robots unavailable, which means crawling is allowed. The terms page is then used as the deciding check.

## Verdict table

| Source | Robots verdict | Terms verdict | Data path | Open notices seen | Closing date + direct link | Verdict |
|---|---|---|---|---|---|---|
| DRDO RAC (rac.gov.in) | Unavailable (403 to curl and browser, HTML "Forbidden" body), so allowed | No automation ban. Reproduction restricted (copyright). | Static HTML (server-rendered). No XHR. | 1 listed as ongoing (Adv #157), but its closing date 19-Jun-2026 has passed, so 0 effectively open | Yes: closing date in HTML; direct PDF links (download/advt_157.pdf) | **BUILD** (low volume, and it has 0 open right now) |
| UPSC (upsc.gov.in) | Unavailable (/robots.txt 307/302 to homepage, HTML 200 body), so allowed | No automation ban. Reproduction needs permission. | Static HTML list. Notice is PDF-only. | 1 (Advt No. 13-2026) | No closing date in HTML; PDF link present (sites/default/files/AdvtNo-13-2026-Engl-131126_0.pdf) | **SKIP** (closing date only inside PDF; volume 1) |
| RBI (opportunities.rbi.org.in) | Unavailable: /robots.txt returns HTTP 418 "Unauthorised Access" page, not robots rules, so allowed under the rule | No automation ban in rbi.org.in disclaimer; site denies its own robots path to automated clients | Static table (one `<table>`, 32 rows, 16 notices). TSPD bot challenge auto-resolved in plain browser (no interaction). | 16 listed; 1 verified open (Id 5199, closes 23-Nov-2026 17:00 IST). Others not opened. | Yes on detail pages (text date); direct PDF links on detail page | **BUILD** (owner decision 2026-11-18: headed Chrome; a CAPTCHA returns zero jobs; see notes) |
| NCS (ncs.gov.in) | Unavailable: www.ncs.gov.in/robots.txt redirects to homepage HTML, so allowed | No automation ban (Terms & Conditions, 2026-09-28 revision) | SPA. Listing data from POST https://api.ncs.gov.in/api/v1/job-posts/search?page=0&size=20 (undocumented private API). | 29 job posts, 104 vacancies (government filter); mostly ICAR-CMFRI and GRSE contract roles | No closing date on cards; no per-job URL (cards are JS click targets) | **SKIP** (no closing date or direct link in listing; private API) |
| IOCL (iocl.com/latest-job-opening) | Real file (200, User-agent lines): `User-agent: *` / `Allow: /`. Googlebot-only disallows do not apply to other agents. Sitemap: https://iocl.com/sitemap.xml | Terms of Use (modal on /pages/* footer): no automation or scraping ban. Bars copying, reproducing or republishing site material without written permission. | Static HTML list (no table). Dates are in bracketed text. | 0 with an open application window (all shown apply windows have closed). Several EOI/notice items have no dates in the listing. | Yes for apply windows (text dates); direct PDF and apply links (iocl.com/admin/img/UploadedFiles/LatestJobOpening/Files/..., ibpsreg.ibps.in, ioclapply.com) | **BUILD** (store metadata and links only, not copies of PDFs; get the copy clause cleared) |
| NMDC (nmdc.co.in/careers) | Unavailable: /robots.txt returns HTTP 200 "Page Not Found" HTML body (HEAD gives 404), so allowed | No automation ban (Terms & Conditions, Copyright Policy). Reproduction needs permission. | Static HTML list of dated items (dd Month yyyy + PDF size). No XHR for the list. | 0 confirmed open. Latest listed items are dated Sept 2026 and earlier. | No closing date in HTML; direct PDF links present | **SKIP** (no closing dates in HTML, so they would need PDF parsing). Public API not used. |

## Notes per source

**DRDO RAC.** curl and the browser both return 403 for /robots.txt on rac.gov.in. www.rac.gov.in/robots.txt returns 500 to curl. The listing host is rac.gov.in, where the 403 counts as unavailable, so crawling is allowed. The site policy (Website Policies, id=22) has no automation clause. Clause 3 of its Terms restricts reproduction. The Hyperlinking Policy says linking needs no permission. Terms clause 7 asks for permission before linking, which conflicts with the Hyperlinking Policy. Sample saved: rac-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing).

**UPSC.** The notice list is static HTML. The one open notice (No. 13-2026) is PDF-only, so closing dates would need PDF parsing. The website policy has a copyright clause (reproduce with permission, cite the source). It has no automation clause. An extra sample is saved at upsc-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing) even though the verdict is SKIP.

**RBI.** Verdict changed to BUILD on 2026-11-18 by owner decision, after a re-check that day. The robots fetch returns 418 "Unauthorised Access", which is not a robots file, so it counts as unavailable. The disclaimer has no automation or copyright clause.

Today's finding (2026-11-18, system Chrome 157, Playwright 1.62.1, en-IN, Asia/Kolkata):
- Headless Chrome is shown a TSPD challenge, then an image CAPTCHA ("What code is in the image?", audio alternative, answer box). Seen in 3 headless loads. The CAPTCHA is not passed. Sample: `tests/fixtures/rbi-captcha.html`.
- Headed Chrome (on the existing display) reaches the table after a TSPD redirect, with no CAPTCHA. Plain HTML, no XHR listing. Fixture: `tests/fixtures/rbi-vacancies.html`.
- The table is one `<table class="tablebg">`. Date rows are `td.tableheader` ("Nov 02, 2026"), notice rows are `td.link2 a` pointing at `bs_viewcontent.aspx?Id=N`. 17 notices today, not 16 as above. The listing has no closing dates. Closing dates exist only on detail pages, which the provider does not fetch (one page load per run).
- The provider (`sources/providers/rbi.mjs`) launches its own Chrome headed (headless:false) by default. With no DISPLAY (the Pi/Docker seeder) it starts Xvfb on a free display for the run and stops it afterwards, and it returns zero jobs with a log line if Xvfb is missing. Set `RBI_HEADLESS=1` to run headless instead. A CAPTCHA returns zero jobs with a log line. It is never solved or bypassed. The site's behaviour toward headless clients may change, so a server without a display may see CAPTCHAs and get zero jobs.

**NCS.** The terms page is https://ncs.gov.in/terms&condition. It has no automation clause. Listing data comes from a POST to https://api.ncs.gov.in/api/v1/job-posts/search?page=0&size=20. This is the site's own private API, not a documented one. Cards show "N days ago", applicant counts and salary, but no closing date. Cards are JS click targets with no href. A closing date would require a detail view per card, and the listing data has no direct notice link. The 29-post count is mostly private contract postings from ICAR-CMFRI and GRSE. Their relation to official government recruitment would need checking.

**IOCL.** The site's Terms of Use (footer modal "Terms of Use", id termsContent) forbid copying, modifying or republishing site material without written permission. They do not ban automated access. The recommendation depends on storing only metadata (title, dates, URLs) and linking out, never copies of PDFs. The copy clause should be cleared before going live. Sample saved: iocl-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing) (about 1.3 MB, because the page carries inline scripts). Note: the "Travel Reimbursement Claim" item closes 30/11/2026 but is a candidate claim form, not a recruitment notice.

**NMDC.**
- The public API needs a key that the brief says is embedded in the client JavaScript. I did not verify that, and I did not extract or use any key. Per the brief, do not use it.
- The first browser load of /careers once landed on an error page titled "ukpsc.gov.in". A second load was normal. This may have been a transient redirect.
- The copyright policy requires permission to reproduce, with contact corpcom[at]nmdc[dot]co[dot]in.

## Corrections to the earlier agent

- The NMDC /robots.txt and UPSC /robots.txt paths both return HTML, not robots rules. The earlier agent may have read those as rules. The correct outcome is "unavailable, allowed".
- RBI was not checked properly before; the robots path is a 418 block page.
- Several sources are blocked for curl (RAC 403) but load fine in a normal browser. The 403 alone does not mean a source is unavailable.

## Outputs

- Report: `docs/gov-recheck/recheck-A.md`
- Samples (BUILD): rac-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing), iocl-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing)
- Extra sample (SKIP, kept for reference): upsc-sample.html (removed, Nov 2026: third-party page captures are not republished; the provider fixtures in tests/fixtures/ cover parsing)
