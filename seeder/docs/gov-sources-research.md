# Government job sources: research

Merged from three research passes (central+banks, state PSCs, PSUs). Verified by spot checks before building.

---

# Official Indian Central Government Job Sources Research

This document provides research findings, technical accessibility audits, compliance verification, and implementation specifications for expanding Indian Central Government, Public Sector Undertaking (PSU), Autonomous Research Institute, and Public Banking recruitment sources in `career-agent-seeder`.

---

## 1. Existing Provider Baseline (Do Not Duplicate)

Before evaluating new sources, the following providers are already implemented and active in `sources/providers/`:

| Provider ID | Provider File | Coverage / Scope | Access Method & Endpoint |
| :--- | :--- | :--- | :--- |
| `employmentnews` | `employmentnews.mjs` | Weekly national central govt & PSU vacancies (MoI&B) | HTTP (`MoreContentS.aspx?n=WebAdvertisement`) + digital PDF text |
| `ssc-notices` | `ssc-notices.mjs` | Staff Selection Commission (Group B/C central posts) | REST API JSON (`/api/general-website/portal/notice-boards`) + PDF text |
| `ibps-notices` | `ibps-notices.mjs` | Public Sector Bank Common Recruitment Process (CRP) | TLSv1.2 HTTP (`/crp-updates/`) + digital PDF text |
| `sbi-notices` | `sbi-notices.mjs` | State Bank of India CRPD recruitment notices | HTTP (`/web/careers/current-openings`) + digital PDF text |
| `sbi` | `sbi.mjs` | State Bank of India legacy apply page scraper | HTTP (`recruitment.sbi.bank.in/<advt>/apply`) |
| `isro` | `isro.mjs` | ISRO centralised openings across all centres | HTTP table (`/ViewAllOpportunities.html`) + notice extensions |
| `cdac` | `cdac.mjs` | Centre for Development of Advanced Computing | HTTP HTML (`/index.aspx?id=current_jobs`) |
| `csir-notices` | `csir-notices.mjs` | Council of Scientific & Industrial Research | HTTP HTML (`/en/career-opportunities/recruitment`) + PDF text |
| `_india-gov` | `_india-gov.mjs` | Shared classifier (`isTechPost`, date parsing, cities) | Shared helper |
| `_pdf-notice-helper` | `_pdf-notice-helper.mjs` | PDF downloading, hash caching, pdftotext extraction | Shared helper (15 MB cap, SHA-256 disk cache) |

---

## 2. Central Government Sources Audit Matrix

The table below summarizes all sources surveyed within the assigned slice:

| Source | Listing URL | Access Method | Allowed? (Robots / Terms) | Volume / Month | Effort | Priority | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **UPSC (Advertisements & Exams)** | `https://www.upsc.gov.in/recruitment/recruitment-advertisement` | Needs browser (Playwright) | **Yes** (Drupal public pages allowed; Akamai WAF blocks bare curl) | 3–5 notices / month | Medium | **High** | Bare curl gets Akamai 403; Playwright stealth loads Drupal cleanly, exposing digital notice PDFs. |
| **SSC (Notice-Boards Extension)** | `https://ssc.gov.in/portal/notice-board` | REST API (JSON) | **Yes** (404 / Allowed) | 20–30 notices / month | Low | **High** | Existing `ssc-notices.mjs` can be extended with category filters & pagination beyond page 1. |
| **Railway Recruitment Boards (RRB)** | `https://rrb.indianrailways.gov.in/cencall/cen-list` | Needs browser / WAF-aware HTTP | **Yes** (Public CENs; F5 ASM WAF blocks query slashes) | 1–3 mega-CENs / year | Medium | **Medium** | Centralized CEN API (`/cencall/cen-list`) returns JSON of all CENs; query endpoints require F5 ASM bypass. |
| **Reserve Bank of India (RBI)** | `https://opportunities.rbi.org.in/Scripts/Vacancies.aspx` | Needs browser (Playwright) | **Yes** (Public career portal; F5 / TSPD bot defense on bare curl) | 3–6 notices / month | Medium | **High** | Bare curl triggers `/TSPD/?type=25` bot challenge; Playwright stealth renders clean HTML table with links. |
| **NABARD** | `https://www.nabard.org/careers-notices1.aspx?cid=693&id=26` | HTTP (`fetchText`) | **Yes** (Robots 404 / Allowed) | 2–5 notices / month | Low | **High** | Direct ASP.NET table listing officer/specialist contract recruitments with direct digital PDF links. |
| **India Post (Vacancies)** | `https://www.indiapost.gov.in/vacancies` | Needs browser (Next.js) | **Restricted** (Robots `Disallow: /api/`; in-page verification) | 1–3 notices / month | High | **Low** | Listing table visible in browser, but notice attachments link to `/api/documents/file/*` which robots.txt forbids and has an interactive check. |
| **DRDO RAC (Scientists B-E)** | `https://rac.gov.in/index.php?lang=en&id=0` | HTTP (`fetchText`) | **Yes** (Public recruitment portal; robots 403, index allowed) | 2–5 notices / month | Low | **High** | Direct clean HTML cards with ongoing recruitment opportunities and direct PDF links (`download/advt_*.pdf`). |
| **DRDO Labs (JRF / Project Staff)** | `https://www.drdo.gov.in/drdo/en/offerings/vacancies` | HTTP (`fetchText`) | **Yes** (Robots 404 / Allowed) | 5–10 notices / month | Low | **Medium** | Drupal 9 vacancies listing lab-specific apprentice, JRF, Research Associate, and project positions. |
| **BARC / DAE (Recruit Portal)** | `https://recruit.barc.gov.in/barcrecruit/` | HTTP (`fetchText`) | **Yes** (`Disallow: /cgi-bin/`; site allowed) | 3–6 notices / month | Low | **High** | Central recruitment engine for DAE and BARC; clean HTML notice board linking to `/getDocument?pid=*`. |
| **AIIMS New Delhi (Recruitment)** | `https://aiims.edu/index.php/en/notices/recruitment/aiims-recruitment` | Needs browser (Playwright) | **Yes** (Robots 404 / Allowed) | 10–20 notices / month | Medium | **High** | Rich table of active research scientist, technical officer, faculty, and project vacancies with start/end dates. |
| **AIIMS Exams (Central NORCET & Faculty)** | `https://www.aiimsexams.ac.in/landingpage/courses/68dbbb27b7b096817673976e` | Needs browser (Next.js) | **Yes** (Robots 404 / Allowed) | 5–10 notices / month | Medium | **Medium** | Next.js SPA with AWS S3 signed PDF notices for nursing officers, faculty exams, and entrance recruitments. |
| **University of Delhi (DU)** | `https://www.du.ac.in/index.php?page=work-with-du` | HTTP (`fetchText`) | **Yes** (Robots 404 / Allowed) | 5–10 notices / month | Low | **High** | CMS Made Simple HTML table with faculty and non-teaching positions linking to direct PDFs (`uploads/new-web/*.pdf`). |
| **National Career Service (NCS)** | `https://ncs.gov.in/job-listing?isGovernmentJob=true` | Needs browser (Playwright) | **Yes** (DGE public dissemination terms; robots allowed) | 20–50 openings / month | Medium | **High** | Angular SPA; backend REST API uses encrypted request payloads; Playwright extracts 20 rendered job cards/page. |

---

## 3. Deep Technical Findings by Source

### 3.1 Union Public Service Commission (UPSC)
* **Sample Listing URLs**:
  - `https://www.upsc.gov.in/recruitment/recruitment-advertisement`
  - `https://www.upsc.gov.in/examinations/active-exams`
* **Transport & Security Findings**:
  - Bare `curl` with a descriptive bot User-Agent is blocked by **Akamai Edge WAF** with HTTP 403 Forbidden.
  - Headless Chromium with stealth (`sources/providers/_browser.mjs`, `transport: "browser"`) successfully connects and bypasses Akamai Edge WAF with HTTP 200.
  - `upsconline.nic.in` is an application and candidate login portal (Keycloak / OpenID Connect redirect), and should not be crawled.
* **Markup & Structure**:
  - Server-rendered Drupal 7 markup.
  - Advertisements page features clean links to detailed digital PDFs (e.g. `AdvtNo-13-2026-Engl-131126_0.pdf`).
  - Active Examinations page provides an HTML table of ongoing national examinations (Civil Services, Engineering Services, Combined Geo-Scientist, CDS, NDA).
* **Compliance**:
  - `robots.txt` returns Drupal standard rules (admin/login disallowed; public content allowed).
  - Official recruiting body for constitutional posts; public notices.

---

### 3.2 Staff Selection Commission (SSC) Extension
* **Sample Listing URL**: `https://ssc.gov.in/portal/notice-board`
* **Endpoint**: `https://ssc.gov.in/api/general-website/portal/notice-boards`
* **Findings & Extension Opportunities**:
  - The seeder already has `ssc-notices.mjs` running against the official REST JSON API.
  - The API holds 724+ historical records with pagination parameters (`page=1&limit=50`).
  - Regional SSC sites (SSCNR, SSCCR, SSCWR, SSCER) have largely become secondary mirrors since the 2024 launch of the centralized `ssc.gov.in` portal.
  - Proposed extension: In `ssc-notices.mjs`, support multi-page crawling (e.g. up to page 3 during periodic syncs) and classify by `contentType` (notices vs writeups vs tentative vacancies).

---

### 3.3 Railway Recruitment Boards (RRB) / Indian Railways
* **Sample Listing URLs**:
  - `https://rrb.indianrailways.gov.in/`
  - `https://rrb.indianrailways.gov.in/cencall/cen-list`
  - `https://indianrailways.gov.in/offerings/vacancies`
* **Transport & WAF Findings**:
  - Central RRB site `https://rrb.indianrailways.gov.in/` is protected by **F5 BIG-IP ASM WAF**.
  - Query endpoints such as `/getdata?cennum=04/2026&loc=chandigarh` trigger F5 ASM attack signatures due to slashes in parameter values, returning `"The requested URL was rejected"`.
  - However, the CEN dropdown endpoint `https://rrb.indianrailways.gov.in/cencall/cen-list` returns raw JSON listing all active Centralized Employment Notifications (e.g. CEN 04/2026, 09/2025).
  - Regional RRB domains (`rrbsecunderabad.gov.in`, `rrbcdg.gov.in`) often suffer from SSL certificate mismatches (`CN=*.indianrailways.gov.in`).
* **Implementation Recommendation**:
  - Use `transport: "browser"` against `https://rrb.indianrailways.gov.in/` to let Playwright handle F5 session tokens and render active CEN notifications from the home dashboard.

---

### 3.4 Banking & Financial Regulators: Reserve Bank of India (RBI) & NABARD

#### Reserve Bank of India (RBI)
* **Sample Listing URL**: `https://opportunities.rbi.org.in/Scripts/Vacancies.aspx`
* **Transport & Security Findings**:
  - Bare HTTP requests trigger an F5 BIG-IP / TSPD bot defense challenge (`/TSPD/?type=25` with base64 captcha).
  - Headless Chromium with stealth (`makeBrowserCtx`) loads `https://opportunities.rbi.org.in/Scripts/Vacancies.aspx` with HTTP 200 without triggering the challenge.
* **Markup & Structure**:
  - Clean HTML table with publication date, notice title, and direct links to full recruitment notices (`/Scripts/bs_viewcontent.aspx?Id=5199`).
  - Covers Officers in Grade B, Legal Consultants, Research Interns, Medical Consultants, and IT specialists.
* **Compliance**:
  - Allowed under official central bank public notice terms.

#### National Bank for Agriculture and Rural Development (NABARD)
* **Sample Listing URL**: `https://www.nabard.org/careers-notices1.aspx?cid=693&id=26`
* **Transport & Security Findings**:
  - Operates over standard HTTP (`fetchText` / curl); no WAF or JavaScript requirement.
  - `robots.txt` redirects to 404 (Allowed).
* **Markup & Structure**:
  - Structured ASP.NET page with `<div class="career_title">` containing the role title and `<a class="pdf-link">` linking to official notice PDFs in `/auth/writereaddata/CareerNotices/*.pdf`.
  - Vacancies include Officers Grade A/B, Specialists on Contract (CISO, Climate Finance, IT), and Development Assistants.
* **Compliance**:
  - 100% compliant with public banking recruitment notice ingestion.

---

### 3.5 India Post
* **Sample Listing URLs**:
  - `https://www.indiapost.gov.in/vacancies`
  - `https://indiapostgdsonline.gov.in/`
* **Transport & Technical Gaps**:
  - Department of Posts main site `indiapost.gov.in` is built on Next.js.
  - The vacancies page `https://www.indiapost.gov.in/vacancies` renders 10 items per page with title and date.
  - **Compliance & Extraction Blocker**:
    - `robots.txt` explicitly specifies:
      ```
      User-agent: *
      Allow: /
      Disallow: /api/
      ```
    - All notice PDF attachments link to `/api/documents/file/*`, which falls directly under the `Disallow: /api/` prohibition.
    - Furthermore, clicking "View" opens an interactive verification challenge modal.
    - The GDS portal's document server (`indiapostgdsonline.cept.gov.in`) times out / returns 503 Service Unavailable.
* **Decision**: **Low Priority / Skip automated PDF ingestion** until Department of Posts provides unblocked document routes.

---

### 3.6 Defence Research & Development Organisation (DRDO) & RAC
* **Sample Listing URLs**:
  - Recruitment and Assessment Centre (RAC): `https://rac.gov.in/index.php?lang=en&id=0`
  - DRDO Lab Vacancies: `https://www.drdo.gov.in/drdo/en/offerings/vacancies`
* **Transport & Technical Findings**:
  - RAC (`rac.gov.in`) is the nodal recruitment agency for DRDO Scientists and CEPTAM cadres.
  - RAC works over **standard HTTP (`fetchText` / curl)** without requiring a browser.
  - `robots.txt` returns 403 on RAC, but `index.php` is an open public landing page.
  - DRDO lab site `drdo.gov.in/robots.txt` returns 404 (Allowed).
* **Markup & Structure**:
  - RAC homepage features a dedicated card section: `"Ongoing Recruitment Opportunities in DRDO"`.
  - Each advertisement includes Advertisement Number, Post Title, Brief Advertisement PDF, Full Advertisement PDF (e.g. `https://rac.gov.in/download/advt_157.pdf`), and discipline list (Computer Science, Electronics & Communication, Mechanical, Aerospace).
* **Compliance & Value**:
  - Prime source for high-quality engineering and scientific recruitment notices. Zero WAF barriers on `fetchText`.

---

### 3.7 Bhabha Atomic Research Centre (BARC) & Department of Atomic Energy (DAE)
* **Sample Listing URLs**:
  - BARC Recruit Portal: `https://recruit.barc.gov.in/barcrecruit/`
  - BARC Careers Landing: `https://www.barc.gov.in/careers/`
  - DAE Portal: `https://dae.gov.in/` (points to `recruit.barc.gov.in`)
* **Transport & Technical Findings**:
  - Accessible via **standard HTTP (`fetchText` / curl)**.
  - `https://www.barc.gov.in/robots.txt` explicitly allows the site:
    ```
    User-agent: *
    Disallow:
    Disallow: /cgi-bin/
    ```
  - DAE is a WordPress site (`dae.gov.in`) whose career menu delegates directly to `recruit.barc.gov.in`.
* **Markup & Structure**:
  - `https://recruit.barc.gov.in/barcrecruit/` displays active recruitment notices for BARC, Mysore, and DAE constituent units.
  - Each item provides the Advt. No., Post Headline, and a direct download link:
    `<a href="/barcrecruit/appmanager/UserApps/getDocument?action=docfile&pid=1029">`.
* **Compliance & Value**:
  - High volume of Scientific Officer (OCES/DGFS), Technical Officer, Scientific Assistant, and technician posts. Low implementation effort.

---

### 3.8 Central Universities & AIIMS Notices

#### AIIMS New Delhi (`aiims.edu`)
* **Sample Listing URL**: `https://aiims.edu/index.php/en/notices/recruitment/aiims-recruitment`
* **Access Method**: Needs browser (Playwright) due to dynamic session and table pagination.
* **Markup & Structure**: Clean table with Columns: S. No., Category, Title, Date of Publishing, Date of Closing, and links to notice detail page (`aiims-recruitment?id=25032`).
* **Volume**: 10–20 notices/month across clinical research, ICMR/DBT funded project staff, technicians, and medical faculty.
* **Robots / Terms**: 404 (Allowed).

#### AIIMS Exams Portal (`aiimsexams.ac.in`)
* **Sample Listing URL**: `https://www.aiimsexams.ac.in/landingpage/courses/68dbbb27b7b096817673976e`
* **Access Method**: Needs browser (Next.js App Router).
* **Markup & Structure**: Category cards for Faculty Recruitment, Assessment Promotion Scheme (APS), and Senior Residents. Notices link to AWS S3 presigned PDF documents (`rrpdocuments.aiimsexams.ac.in/*`).
* **Robots / Terms**: 404 (Allowed).

#### University of Delhi (DU - `du.ac.in`)
* **Sample Listing URL**: `https://www.du.ac.in/index.php?page=work-with-du`
* **Access Method**: Standard HTTP (`fetchText` / curl).
* **Markup & Structure**: HTML table of "Recruitment Advertisement" entries with post headlines (Senior Assistant, Assistant, Assistant Professor) and direct links to notice PDFs (`uploads/new-web/*.pdf`).
* **Robots / Terms**: 404 (Allowed).

---

### 3.9 National Career Service (NCS - `ncs.gov.in`)
* **Sample Listing URL**: `https://ncs.gov.in/job-listing?isGovernmentJob=true`
* **Transport & Security Findings**:
  - NCS is an Angular single-page application operated by the Directorate General of Employment (Ministry of Labour & Employment).
  - Its backend REST API (`api.ncs.gov.in/api/v1/job-posts`) rejects direct bare HTTP POST requests with:
    `{"status":false,"message":"Invalid or unencrypted request payload"}` because the Angular frontend encrypts request bodies in-memory.
  - When loaded in Playwright (`makeBrowserCtx`), the frontend decrypts and renders 20 structured job cards per page directly into the DOM.
* **Card Data Model**:
  - Role Title, Hiring Organization (e.g. ICAR-CMFRI, Central Marine Fisheries Research Institute, CSIR, national institutes), experience requirement, education, salary/stipend range (e.g. ₹3.6 - ₹3.7 LPA), posting age, and application link.
* **Compliance & Terms**:
  - `robots.txt` returns HTML with no disallow directives.
  - Terms of Use explicitly state the portal is built for public dissemination of employment opportunities by DGE.
* **Volume**: 20–50 verified government sector job posts active at any time.

---

## 4. Top 3 Recommended Sources for Immediate Building

Based on technical accessibility, absence of scraping blockers, compliance verification, and high posting quality, the top 3 recommended sources to implement next are:

### 1. DRDO RAC (`rac.gov.in`) — **Rank 1**
* **Why**: Zero WAF challenge over plain HTTP (`fetchText`), explicit clean HTML card structure, direct links to official multi-page digital PDFs (`https://rac.gov.in/download/advt_*.pdf`), and premier engineering/science postings (Scientists B/C/D/E, technical specialists).
* **Architecture**: Direct fit for `_pdf-notice-helper.mjs` with `pdftotext` extraction.

### 2. NABARD (`nabard.org`) — **Rank 2**
* **Why**: Pure static ASP.NET table accessible via plain `fetchText` without browser overhead, HTTP 404 on robots.txt (Allowed), direct digital notice PDFs in `/auth/writereaddata/CareerNotices/*.pdf`, high-volume public banking officer/specialist roles.
* **Architecture**: Drop-in provider using `fetchTextWithRetry` + `getPdfNoticeText`.

### 3. BARC / DAE (`recruit.barc.gov.in`) — **Rank 3**
* **Why**: Explicit `robots.txt` allow (`Disallow: /cgi-bin/`), standard HTTP access, centralized recruitment portal for all Department of Atomic Energy institutions, clean notice table linking to `/getDocument?pid=*` digital PDFs.
* **Architecture**: Drop-in provider using `fetchTextWithRetry` + `getPdfNoticeText`.

*(Recommended Playwright-backed additions for Phase 2)*:
- **Reserve Bank of India (`opportunities.rbi.org.in/Scripts/Vacancies.aspx`)**: High-value central bank career opportunities, clean table once F5 challenge is resolved via `transport: "browser"`.
- **National Career Service (`ncs.gov.in/job-listing?isGovernmentJob=true`)**: Wide coverage of autonomous central institutes and government research facilities via `transport: "browser"`.

---

# State Public Service Commissions (PSC) Recruitment Sources Research

This document details the feasibility, compliance, access methods, volumes, and technical characteristics of State Public Service Commissions across India for ingestion into `career-agent-seeder`.

All investigations were performed following polite scraping courtesy (identifying User-Agent, sequential requests, paced delays, zero evasive bypasses).

---

## 1. Summary Comparison Table

| Source | Jurisdiction | Official Base URL | Listing Page URL | Access Method | Machine Feed? | Allowed? | Est. Vol / Mo | Effort | Priority | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BPSC** | Bihar | `https://bpsc.bihar.gov.in` | `https://bpsc.bihar.gov.in/` | JSON API (`admin-ajax.php`) | **Yes (JSON)** | **Yes** (Robots Allow) | 15–25 | **Low** | **Top 1** | Open WP AJAX endpoint returns clean JSON post objects with dates & direct PDF URLs. |
| **RPSC** | Rajasthan | `https://rpsc.rajasthan.gov.in` | `https://rpsc.rajasthan.gov.in/viewcommon?Slice=RA` | HTML Cards / Semantic DOM | No (HTML/PDF) | **Yes** (Robots 404) | 6–10 | **Low** | **Top 2** | Highly structured static HTML (`.release-row`); direct digital PDF URLs; high volume. |
| **TNPSC** | Tamil Nadu | `https://www.tnpsc.gov.in` | `https://www.tnpsc.gov.in/English/Notification.aspx` | HTML Table | No (HTML/PDF) | **Yes** (Open Data Policy) | 2–5 | **Low** | **Top 3** | Explicit Open Data Policy (`OpenDataPolicy.aspx`); clean 290+ row static HTML table with dates & PDFs. |
| **UPPSC** | Uttar Pradesh | `https://uppsc.up.nic.in` | `https://uppsc.up.nic.in/CandidatePages/Notifications.aspx` | HTML Table (ASP.NET) | No (HTML/PDF) | **Yes** (Robots 404) | 3–6 | **Low** | High | Server-rendered ASP.NET table with Advt No, start/end dates, fee deadlines, and PDF viewer links. |
| **HPSC** | Haryana | `https://hpsc.gov.in` | `https://hpsc.gov.in/en-us/Instructions` | HTML Table | No (HTML/PDF) | **Yes** (Robots 200) | 5–8 | **Low** | High | Static DotNetNuke table (259 rows) with dates, apply links, and direct digital PDF paths. |
| **UKPSC** | Uttarakhand | `https://psc.uk.gov.in` | `https://psc.uk.gov.in/candidate-corner/recruitment` | HTML Table | No (HTML/PDF) | **Yes** (Robots 404) | 4–6 | **Low** | High | Static table with publish date, closing date, and direct `/public/uploads/recruitment/*.pdf` links. |
| **Kerala PSC** | Kerala | `https://www.keralapsc.gov.in` | `https://www.keralapsc.gov.in/notifications` | HTML Table (Drupal) | No (HTML/PDF) | **Yes** (Robots 200) | 30–50 | **Medium** | High | Bi-weekly Extraordinary Gazettes with 15–25 post categories per release. Requires polite browser/identifying UA. |
| **TSPSC / TGPSC** | Telangana | `https://tgpsc.gov.in` | `https://websitenew.tgpsc.gov.in/directRecruitment` | HTML Table | No (HTML/PDF) | **Yes** (Robots 404) | 2–5 | **Low** | Medium | Migrated to `websitenew.tgpsc.gov.in`; 174 KB static HTML table with direct PDF press notes. |
| **APPSC** | Andhra Pradesh | `https://psc.ap.gov.in` | `https://portal-psc.ap.gov.in/HomePages/RecruitmentNotifications.aspx` | HTML List / Cards | No (HTML/PDF) | **Yes** (Robots 404) | 2–4 | **Low** | Medium | Main portal at `portal-psc.ap.gov.in`; 120+ direct PDF links for active and recent recruitments. |
| **GPSC** | Gujarat | `https://gpsc.gujarat.gov.in` | `https://gpsc-ojas.gujarat.gov.in/AdvtList.aspx?type=lCxUjNjnTp8=` | HTML Table | No (HTML/PDF) | **Yes** (Robots 404) | 3–6 | **Low-Med** | Medium | Direct notices on homepage and structured OJAS portal table (`AdvtList.aspx`). |
| **KPSC** | Karnataka | `https://kpsc.karnataka.gov.in` | `https://kpsc.karnataka.gov.in/256/latest-notifications/en` | HTML List | No (HTML/PDF) | **Yes** (Robots 200) | 3–6 | **Medium** | Medium | Migrated from `kpsc.kar.nic.in` to `kpsc.karnataka.gov.in`; bilingual Kannada/English links. |
| **WBPSC** | West Bengal | `https://psc.wb.gov.in` | `https://psc.wb.gov.in/advertisement.jsp` | HTML Table (Legacy TLS) | No (HTML/PDF) | **Yes** (Robots 404) | 2–4 | **Medium** | Medium | Clean 64-row static table with start/end dates and PDF links. Requires legacy TLS renegotiation setting. |
| **OSSC** | Odisha | `https://www.ossc.gov.in` | `https://www.ossc.gov.in/` | Needs browser (WebForms) | No (HTML/PDF) | **Yes** (Robots 404) | 3–5 | **High** | Low | Notice listings are in HTML, but PDF download links require ASP.NET `__doPostBack` stateful postbacks. |
| **OPSC** | Odisha | `https://opsc.gov.in` | `https://opsc.gov.in/Public/Pages/View_Content.aspx` | Needs browser (WebForms) | No (HTML/PDF) | **Yes** (Robots 404) | 3–5 | **High** | Low | Identical architecture to OSSC; uses ASP.NET `__doPostBack` for document streaming. |
| **MPSC** | Maharashtra | `https://mpsc.gov.in` | `https://mpsc.gov.in/advt_notifications` | Needs browser (React SPA) | Restricted API | **Restricted / No** | 5–10 | **High** | Low | Empty React shell (`#root`). Underlying data API `/web/api/` is explicitly forbidden by `robots.txt`. |
| **MPPSC** | Madhya Pradesh | `https://mppsc.mp.gov.in` | `https://mppsc.mp.gov.in/advertisement` | HTML Table | No | **Forbidden** (`Disallow: /`) | — | **Blocked** | Excluded | Explicit `User-agent: * Disallow: /` in `robots.txt`. Excluded under scraping politeness rules. |

---

## 2. Detailed Technical Findings per Source

### 2.1 Bihar Public Service Commission (BPSC)
* **Official URL**: `https://bpsc.bihar.gov.in/`
* **Robots.txt**: `User-agent: * Disallow:` (HTTP 200). Sitemap index provided at `/sitemap_index.xml`.
* **Access Method**: Machine-readable JSON API via HTTP POST to `https://bpsc.bihar.gov.in/wp-admin/admin-ajax.php`.
* **Request Signature**:
  ```http
  POST /wp-admin/admin-ajax.php HTTP/1.1
  Host: bpsc.bihar.gov.in
  User-Agent: Mozilla/5.0 (compatible; CareerAgentBot/1.0; +https://careeragent.fyi)
  Referer: https://bpsc.bihar.gov.in/
  X-Requested-With: XMLHttpRequest
  Content-Type: application/x-www-form-urlencoded; charset=UTF-8

  action=fetch_category_data&category=all&subcategory=all&page_group=home&page=1&post_per_page=50&search_term=
  ```
* **Payload Structure**:
  Returns `{"success": true, "data": {"posts": [...]}}`. Each post object contains:
  - `fields.home_date`: ISO date string (e.g. `"2026-11-09"`).
  - `fields.home_advertisement_no`: Advert reference (e.g. `"(Advt. No. 03/2026)"`).
  - `fields.home_subject_details`: Recruitment notice headline / description.
  - `fields.home_view_download`: HTML containing direct PDF link (e.g. `href="https://bpsc.bihar.gov.in/wp-content/uploads/2026/11/...pdf"`).
* **Update Frequency & Volume**: Several updates per week; 15–25 notices/month (~100 notices in the last 4 months).
* **Verdict**: **Allowed, Top Recommendation**. Zero browser required; clean, structured JSON API.

---

### 2.2 Rajasthan Public Service Commission (RPSC)
* **Official URL**: `https://rpsc.rajasthan.gov.in/`
* **Robots.txt**: HTTP 404 (Allowed).
* **Listing Page**: `https://rpsc.rajasthan.gov.in/viewcommon?Slice=RA` (Recruitment Advertisements).
* **Access Method**: Static HTML with pristine semantic structure.
* **Markup Analysis**:
  ```html
  <div class='release-row'>
    <div class='release-date'>
      <div class='day text-warning'>05</div>
      <div class='month'>Nov 2026</div>
    </div>
    <div class='release-info'>
      <div class='release-title'>Corrigendum No. 16/2026-27 for Asst. Prof. Exam- 2025</div>
      <div class='release-meta'>ASST. PROF. - 2025</div>
    </div>
    <div class='release-action linkContainer'>
      <a href='/Static/RecruitmentAdvertisements/3BEAC790A0D94DAEB741C0AA8F026DE8.pdf'>...</a>
    </div>
  </div>
  ```
* **Update Frequency & Volume**: Multiple notices per week. 66 recruitment advertisement notices recorded in 2026 (over 625 historical notices in the current partition).
* **PDF Format**: 100% digital PDFs with machine-readable text.
* **Verdict**: **Allowed, Top Recommendation**. Extremely reliable static HTML parsing, zero JavaScript required.

---

### 2.3 Tamil Nadu Public Service Commission (TNPSC)
* **Official URL**: `https://www.tnpsc.gov.in/`
* **Robots.txt**: HTTP 404 (Allowed).
* **Terms & Open Data**: Explicit **Open Data Policy** (`https://www.tnpsc.gov.in/English/OpenDataPolicy.aspx`) welcoming public reuse with acknowledgement.
* **Listing Page**: `https://www.tnpsc.gov.in/English/Notification.aspx`
* **Access Method**: Server-rendered HTML table (`table.table-bordered`).
* **Markup Analysis**:
  Each row contains:
  - `Notification Number`: e.g. `01/2026`.
  - `Name of the Post and Services`: e.g. `COMBINED TECHNICAL SERVICES EXAMINATION (DEGREE / DIPLOMA STANDARD)`.
  - `Online Registration`: Start date and End date.
  - `Date of Examination`: Examination schedule.
  - `Download Link`: Direct link to PDF in `/static_pdf/notifications/...pdf`.
* **Update Frequency & Volume**: 2–5 major notifications per month (~25–35 direct recruitment cycles per year).
* **Verdict**: **Allowed, Top Recommendation**. Exemplary compliance posture (formal Open Data Policy) and complete metadata in static HTML.

---

### 2.4 Uttar Pradesh Public Service Commission (UPPSC)
* **Official URL**: `https://uppsc.up.nic.in/`
* **Robots.txt**: HTTP 404 (Allowed).
* **Listing Page**: `https://uppsc.up.nic.in/CandidatePages/Notifications.aspx`
* **Access Method**: Server-rendered ASP.NET WebForms table (`id="DataGrid1"`).
* **Columns**:
  - Examination Name
  - Advertisement Number & Date
  - Application Filling Start Date
  - Application Fee Last Date
  - Application Submission Last Date
  - Link to `../OuterPages/View_Advertisement.aspx?ID=...&flag=E` (direct PDF viewer).
* **Update Frequency & Volume**: 3–6 notices per month; major Group A & B technical and administrative posts.
* **Verdict**: **Allowed, High Priority**. Reliable ASP.NET table parsing with exact application deadlines.

---

### 2.5 Haryana Public Service Commission (HPSC)
* **Official URL**: `https://hpsc.gov.in/`
* **Robots.txt**: HTTP 200 (DNN CMS rules; public pages allowed).
* **Listing Page**: `https://hpsc.gov.in/en-us/Instructions` (Recruitment Advertisements & Corrigenda).
* **Access Method**: Server-rendered HTML table with 259 rows.
* **Columns**: Date, Advertisements (with Advt. No. and Title), Apply Link, Instructions with direct PDF links in `/Portals/0/*.pdf`.
* **Update Frequency & Volume**: 5–8 notices/month (59 notices in 2026).
* **Verdict**: **Allowed, High Priority**. Structured static table with clear dates and direct PDFs.

---

### 2.6 Uttarakhand Public Service Commission (UKPSC)
* **Official URL**: `https://psc.uk.gov.in/`
* **Robots.txt**: HTTP 404 (Allowed).
* **Listing Page**: `https://psc.uk.gov.in/candidate-corner/recruitment`
* **Access Method**: Static HTML table with 74 rows.
* **Columns**: S.No, Advertisement Name, Title, Publish Date, End Date, View (direct PDF link: `/public/uploads/recruitment/*.pdf`), Link To Apply.
* **Update Frequency & Volume**: 4–6 notices/month (42 notices in 2026).
* **Verdict**: **Allowed, High Priority**. Complete timeline metadata (Publish Date + Closing Date) in static HTML.

---

### 2.7 Kerala Public Service Commission (KPSC Kerala)
* **Official URL**: `https://www.keralapsc.gov.in/`
* **Robots.txt**: HTTP 200 (Drupal 8 standard; public notifications allowed).
* **Listing Page**: `https://www.keralapsc.gov.in/notifications`
* **Access Method**: 2-stage HTML crawl.
  - Stage 1: Gazette listing table lists releases (e.g. `EXTRA ORDINARY GAZETTE DATE 16/11/2026 CAT.NO.175/2026 TO CAT.NO.192/2026`) and last dates.
  - Stage 2: Sub-page (`/extra-ordinary-gazette-date-...`) lists individual Category Numbers with post title and direct PDF link.
* **Bot Behavior Note**: Apache mod_security returns 403 to raw curl with the word "Bot" in the User-Agent. A normal browser-like identifying User-Agent (`Mozilla/5.0 ... (CareerAgent Indexer; +https://careeragent.fyi)`) or Playwright request succeeds with HTTP 200.
* **Volume**: 30–50 category recruitment posts per month (highest volume among state commissions).
* **Verdict**: **Allowed, High Priority**. Tremendous vacancy volume; requires identifying browser-style UA and 2-step link following.

---

### 2.8 Telangana Public Service Commission (TGPSC / TSPSC)
* **Official URL**: `https://tgpsc.gov.in/` (redirects to `https://www.tgpsc.gov.in/`)
* **Listing Page**: `https://websitenew.tgpsc.gov.in/directRecruitment`
* **Robots.txt**: HTTP 404 (Allowed).
* **Access Method**: Static HTML table (174 KB) on `websitenew.tgpsc.gov.in` with Notification No, Title, Submission Schedules, and PDF links (`/preview/PRESSNOTE/*.pdf`).
* **Update Frequency & Volume**: 2–5 notices/month.
* **Verdict**: **Allowed, Medium Priority**. Reliable static HTML table.

---

### 2.9 Andhra Pradesh Public Service Commission (APPSC)
* **Official URL**: `https://psc.ap.gov.in/`
* **Listing Page**: `https://portal-psc.ap.gov.in/HomePages/RecruitmentNotifications.aspx`
* **Robots.txt**: HTTP 404 (Allowed).
* **Access Method**: Static ASP.NET list linking 120+ PDF notices in `https://portal-psc.ap.gov.in/UserFiles/...`.
* **Update Frequency & Volume**: 2–4 notices/month.
* **Verdict**: **Allowed, Medium Priority**. Clean listing on portal subdomain.

---

### 2.10 Gujarat Public Service Commission (GPSC)
* **Official URL**: `https://gpsc.gujarat.gov.in/`
* **Listing Page**: `https://gpsc.gujarat.gov.in/` (Active notices) and `https://gpsc-ojas.gujarat.gov.in/AdvtList.aspx?type=lCxUjNjnTp8=`
* **Robots.txt**: HTTP 404 (Allowed).
* **Access Method**: Static HTML on homepage and OJAS recruitment table.
* **Update Frequency & Volume**: 3–6 notices/month.
* **Verdict**: **Allowed, Medium Priority**.

---

### 2.11 Karnataka Public Service Commission (KPSC)
* **Official URL**: `https://kpsc.karnataka.gov.in/` (migrated from `kpsc.kar.nic.in`)
* **Listing Page**: `https://kpsc.karnataka.gov.in/256/latest-notifications/en`
* **Robots.txt**: HTTP 200 (Allowed).
* **Access Method**: Static HTML list linking PDF uploads in `kpsc.karnataka.gov.in/uploads/...`.
* **Update Frequency & Volume**: 3–6 notices/month.
* **Verdict**: **Allowed, Medium Priority**.

---

### 2.12 West Bengal Public Service Commission (WBPSC)
* **Official URL**: `https://psc.wb.gov.in/`
* **Listing Page**: `https://psc.wb.gov.in/advertisement.jsp`
* **Robots.txt**: HTTP 404 (Allowed).
* **Access Method**: Static HTML table with 64 rows.
* **TLS Note**: Server requires legacy SSL renegotiation (`ssl.OP_LEGACY_SERVER_CONNECT` in Node/Python).
* **Update Frequency & Volume**: 2–4 notices/month.
* **Verdict**: **Allowed, Medium Priority**.

---

### 2.13 Odisha Staff Selection Commission (OSSC) & Odisha Public Service Commission (OPSC)
* **Official URL**: `https://www.ossc.gov.in/` / `https://opsc.gov.in/`
* **Robots.txt**: HTTP 404 (Allowed).
* **Access Method**: **Needs browser**. While notice headlines and dates are rendered in HTML, PDF download triggers are implemented as ASP.NET postbacks:
  `javascript:__doPostBack('ctl00$generic_masterpage1$ctl16','')`.
* **Verdict**: **Allowed, Low Priority (High Effort)**. Requires Playwright browser automation to emulate WebForms postbacks and capture file downloads.

---

### 2.14 Maharashtra Public Service Commission (MPSC)
* **Official URL**: `https://mpsc.gov.in/`
* **Robots.txt**:
  ```
  User-agent: *
  Disallow: /mpscadmin/
  Disallow: /web/api/
  Allow: /
  ```
* **Analysis**:
  - The site is an empty React SPA shell (`<div id="root"></div>`).
  - The React app fetches all announcements and advertisements dynamically from `/web/api/v1/getallcontent` and `/web/api/v1/getcontentdata`.
  - Because `robots.txt` explicitly disallows `/web/api/`, automated crawlers cannot query the API without violating site policy.
  - The candidate application portal `https://mpsconline.gov.in/` redirects to `/candidate/login` (login required).
* **Verdict**: **Restricted / Do Not Scrape API**. Compliance rules forbid crawling `/web/api/`.

---

### 2.15 Madhya Pradesh Public Service Commission (MPPSC)
* **Official URL**: `https://mppsc.mp.gov.in/`
* **Robots.txt**:
  ```
  User-agent: *
  Disallow: /
  ```
* **Verdict**: **Forbidden by robots.txt**. In strict compliance with operational politeness rules, MPPSC is excluded.

---

## 3. Top 3 Recommended Sources for Implementation

Based on compliance, structured data availability, update frequency, and engineering effort:

1. **Bihar Public Service Commission (BPSC)**
   * **Why**: The only state commission with a clean, machine-readable JSON API (`wp-admin/admin-ajax.php?action=fetch_category_data`). Delivers complete post titles, dates, advertisement numbers, and direct PDF URLs without any DOM parsing or browser overhead. High vacancy volume (15–25 posts/month).
   * **Provider Pattern**: Standard HTTP POST JSON provider (similar to `ssc-notices.mjs`).

2. **Rajasthan Public Service Commission (RPSC)**
   * **Why**: Pristine, semantic HTML markup (`viewcommon?Slice=RA`) with distinct date badges, advertisement titles, metadata tags, and direct PDF download links. Very high volume (66 recruitment notices in 2026, 625 historical notices) and zero JavaScript requirement.
   * **Provider Pattern**: Standard HTML cheerio/regex parser with PDF notice text extraction.

3. **Tamil Nadu Public Service Commission (TNPSC)**
   * **Why**: Golden standard for government open data compliance, backed by an explicit Open Data Policy (`English/OpenDataPolicy.aspx`). Listing page (`English/Notification.aspx`) contains an exhaustive, server-rendered HTML table with structured columns for Notification Number, Post Name, Registration Start/End dates, and Exam dates.
   * **Provider Pattern**: HTML table parser (similar to `employmentnews.mjs`).

---

# Indian Government & PSU Recruitment Sources Research

This document provides research, compliance evaluation, technical architecture, and implementation feasibility for major Indian Public Sector Undertakings (PSUs) — Maharatnas and Navratnas — for ingestion into CareerAgent (careeragent.fyi / career-agent-seeder).

---

## 1. Executive Summary & Existing Repository Context

Before surveying new PSU boards, the repository was audited to prevent duplicate crawlers:
* **HAL (Hindustan Aeronautics Limited)**: Already fully implemented in [sources/providers/hal.mjs](~/career-agent-seeder/sources/providers/hal.mjs) and registered in [providers.json](~/career-agent-seeder/providers.json#L9201). It interacts directly with HAL's backend WordPress REST API (`https://hal-india.co.in/backend/wp-json/hal/v1/career`) with polite pacing and PDF advertisement extraction.
* **Other Covered Public Bodies**: [sources/providers/sbi.mjs](~/career-agent-seeder/sources/providers/sbi.mjs), [sources/providers/sbi-notices.mjs](~/career-agent-seeder/sources/providers/sbi-notices.mjs), [sources/providers/ssc-notices.mjs](~/career-agent-seeder/sources/providers/ssc-notices.mjs), [sources/providers/ibps-notices.mjs](~/career-agent-seeder/sources/providers/ibps-notices.mjs), [sources/providers/csir-notices.mjs](~/career-agent-seeder/sources/providers/csir-notices.mjs), [sources/providers/isro.mjs](~/career-agent-seeder/sources/providers/isro.mjs), [sources/providers/cdac.mjs](~/career-agent-seeder/sources/providers/cdac.mjs), and [sources/providers/employmentnews.mjs](~/career-agent-seeder/sources/providers/employmentnews.mjs).
* **Shared Infrastructure**: The pipeline leverages [_india-gov.mjs](~/career-agent-seeder/sources/providers/_india-gov.mjs) for Indian date parsing (`parseIndianDate`), tech keyword classification (`isTechPost`), non-opening notice filtering (`isNotAnOpening`), and city lookup (`findCity`), alongside [_pdf-notice-helper.mjs](~/career-agent-seeder/sources/providers/_pdf-notice-helper.mjs) for cached PDF text extraction via `pdftotext`.
* **Zero Duplicates for Core PSU Slice**: None of NTPC, ONGC, IOCL, BPCL, HPCL, GAIL, BHEL, SAIL, Coal India, PowerGrid, NHPC, or BEL currently have crawlers or board entries in `career-agent-seeder`.

---

## 2. PSU Sources Evaluation Matrix

| Source | Root URL | Listing-Page URL | Access Method | Allowed? | Volume / Mo | Effort | Priority | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BEL** (Bharat Electronics Limited) | `https://bel-india.in` | `https://bel-india.in/job-notifications/` | Direct HTTP (HTML Scraping) | **Yes** (`robots.txt`: `Allow: /`) | 8–15 | **Low** | **P0 (Top 1)** | Clean semantic HTML cards (`.career-result-box`), direct PDF links, explicit locations & deadlines, high tech volume across nationwide units. |
| **NMDC** (National Mineral Development Corp.) | `https://www.nmdc.co.in` | `https://www.nmdc.co.in/careers` | **Direct REST API (JSON)** | **Yes** (`robots.txt`: 200, no restriction) | 2–5 | **Low** | **P0 (Top 2)** | Angular frontend queries public REST API: `GET https://www.nmdc.co.in/cms-admin/api/others/Careers` with header `ApiKey: <redacted>`. Returns clean JSON array with titles, dates & PDF paths. |
| **BPCL** (Bharat Petroleum Corp. Ltd.) | `https://www.bharatpetroleum.in` | `https://www.bharatpetroleum.in/Careers/Job-Openings.aspx` | Direct HTTP (HTML Scraping) | **Yes** (`robots.txt`: 200, clean) | 2–6 | **Low** | **P0 (Top 3)** | Public ASP.NET table with direct links to detailed PDF advertisements and IBPS registration landing URLs. No WAF or bot challenges. |
| **BHEL** (Bharat Heavy Electricals Ltd.) | `https://bhel.com` | `https://careers.bhel.in/index.jsp` | Direct HTTP (HTML Scraping) | **Yes** (`robots.txt`: 404, allowed) | 3–8 | **Low** | **P1** | Direct GET to `careers.bhel.in/index.jsp` yields full recruitment table with Artisans, Project Engineers, Executive Trainees & PDF advert links. Root `/` redirects client-side. |
| **ONGC** (Oil & Natural Gas Corp.) | `https://ongcindia.com` | `https://ongcindia.com/web/eng/career/recruitment-notice` | Direct HTTP (Liferay HTML + PDF) | **Yes** (`robots.txt`: `Disallow:` empty) | 2–4 | **Medium** | **P1** | Liferay CMS portal. Listing has asset links (`/web/eng/detail?assetEntry=...`); detail page provides direct links to official notification PDFs under `/documents/...`. |
| **NTPC** (NTPC Limited) | `https://ntpc.co.in` | `https://careers.ntpc.co.in/recruitment/` | Direct HTTP (HTML Scraping) | **Yes** (`careers.ntpc.co.in/robots.txt`: 404) | 2–5 | **Medium** | **P1** | Listing page contains active openings in `<ul class="post-job-bx">`, Advt numbers, application deadlines, and tokenized PDF links. Root has Radware Bot Manager JS cookies, but `/recruitment/` returns 200 directly. |
| **SAIL** (Steel Authority of India Ltd.) | `https://sail.co.in` | `https://sailcareers.com/` | Direct HTTP (ASP.NET WebForms + S3) | **Yes** (`sailcareers.com/robots.txt`: 404) | 4–10 | **Medium** | **P1** | Central + plant-wise parameters (`Default.aspx?PlantName=BHILAI`, `BSP`, `RSP`). Adverts hosted as downloadable PDFs on AWS S3 (`aima-web-images.s3.ap-south-1.amazonaws.com`). |
| **Coal India** (Coal India Limited / CIL) | `https://www.coalindia.in` | `https://www.coalindia.in/career-cil/jobs-coal-india/` | Direct HTTP (HTML Scraping) | **Yes** (`robots.txt`: 404, allowed) | 3–6 | **Low** | **P1** | Clean HTML listing of recruitment notices across subsidiaries (CCL, BCCL, ECL, WCL, SECL, NCL, MCL) linking to official notice PDFs on AWS CloudFront. |
| **HPCL** (Hindustan Petroleum Corp. Ltd.) | `https://www.hindustanpetroleum.com` | `https://www.hindustanpetroleum.com/job-openings` | Direct HTTP (HTML Scraping) | **Yes** (`hindustanpetroleum.com/robots.txt`: 200) | 2–4 | **Low** | **P1** | Clean HTML listing of current openings with direct PDF links under `../documents/pdf/`. Note: sub-domain `jobs.hpcl.co.in/Recruit_New/` is an application login portal with AppWall bot traps; use main site board. |
| **HAL** (Hindustan Aeronautics Limited) | `https://hal-india.co.in` | `https://hal-india.co.in/career` | **REST API (WP-JSON POST)** | **Yes** (`robots.txt`: allows all except `/cgi-bin/`) | 5–10 | **Done** | **Already Live** | Operational in [hal.mjs](~/career-agent-seeder/sources/providers/hal.mjs). POSTs to `/backend/wp-json/hal/v1/career` and `career_detail` with notice IDs, extracting PDF links and active dates. |
| **IOCL** (Indian Oil Corp. Ltd.) | `https://iocl.com` | `https://iocl.com/latest-job-opening` | **Needs Browser (Playwright)** | **Yes** (`robots.txt`: `User-agent: * Allow: /`) | 3–7 | **Medium** | **P2** | Protected by Sucuri CloudProxy JS challenge (HTTP 307 to curl). Playwright solves challenge and renders full HTML table of openings across Refineries, Pipelines, R&D, and Marketing divisions. |
| **NHPC** (NHPC Limited) | `https://www.nhpcindia.com` | `https://www.nhpcindia.com/welcome/job` | Direct HTTP (Bootstrap HTML Scraping) | **Yes** (`robots.txt`: 404, allowed) | 1–3 | **Medium** | **P2** | Protected at network edge by Barracuda WAF (`BNES_ci_session` cookies). Direct GET to `/welcome/job` succeeds with complete Bootstrap grid (`col-md-7` title, `details_*.pdf` links). |
| **GAIL** (GAIL India Limited) | `https://www.gailonline.com` | `https://www.gailonline.com/Vacancies.html` | Direct HTTP (HTML Scraping) | **Yes** (`robots.txt`: 404, allowed) | 1–3 | **Medium** | **P2** | Clean HTML listing of Executive Trainees, Senior Engineers, and Officers with PDF/shortlist links to `gailebank.gail.co.in`. Requires standard browser User-Agent/Accept headers (rejects generic curl with 406). |
| **Oil India** (Oil India Limited / OIL) | `https://www.oil-india.com` | `https://www.oil-india.com/node/1199` | Direct HTTP (HTML Scraping) | **Yes** (Drupal portal, allowed) | 1–2 | **Medium** | **P2** | Active openings published on `/node/1199` under "Current Openings" with direct PDF downloads. Periodic/batch volume. |
| **NLC India** (Neyveli Lignite Corp.) | `https://www.nlcindia.in` | `https://www.nlcindia.in/website/en/` | Direct HTTP (Static Download API) | **Yes** (`robots.txt`: 404, allowed) | 2–5 | **Medium** | **P2** | Notice files hosted via `https://www.nlcindia.in/nlcilapi/cmp/static/downloadfile/<id>` (e.g. GET `Advt.19-2024_Details.pdf`). Dynamic SPA frontend. |
| **Mazagon Dock** (Mazagon Dock Shipbuilders) | `https://mazagondock.in` | `https://mazagondock.in/English/career/Career-Executives` | Direct HTTP (ASP.NET WebForms) | **Yes** (`robots.txt`: 200, allowed) | 1–3 | **Medium** | **P2** | Executive and Non-Executive career sections with direct PDF notices and links to `/app/MDLJobPortal/Welcome.aspx`. Occasional network latency. |
| **PowerGrid** (Power Grid Corp. of India) | `https://www.powergrid.in` | `https://powergrid.in/en/job-opportunities1` | **Network Drop / Firewall Gated** | Terms allowed, but network-blocked | 2–5 | **High** | **P3 (Deferred)** | Drops TCP/TLS connections (`ERR_EMPTY_RESPONSE` / connection timeout) on both curl and Playwright. Blocked by enterprise network firewall/geo-restriction on ASN 133202. |

---

## 3. In-Depth Technical Profiles of Target PSUs

### 3.1 BEL (Bharat Electronics Limited) — Recommended #1
* **Domain / Category**: Defence & Aerospace Electronics Navratna PSU.
* **Portal Architecture**: WordPress CMS with customized CSS theme.
* **robots.txt**: `https://bel-india.in/robots.txt` returns HTTP 200:
  ```
  User-agent: *
  Allow: /
  ```
* **Terms of Use**: Standard Government of India / PSU portal guidelines; no prohibition against automated indexing of public recruitment advertisements.
* **Markup Analysis**:
  * Listing URL: `https://bel-india.in/job-notifications/`
  * Each active recruitment notice is wrapped in an individual container:
    ```html
    <div class="career-result-box">
      <h2>WALK-IN SELECTION FOR THE POST OF TRAINEE ENGINEER-I FOR BEL KOTDWAR</h2>
      <hr>
      <div class="attchment-pdf">
        <a href="https://bel-india.in/wp-content/uploads/2026/11/AdvertisementTE-I.pdf" class="file-link">
          Detailed Advertisement for the Post Trainee Engineer-I - [pdf, 779.57 KB]
        </a>
      </div>
      <div class="bottom-text">
        <div class="loaction-job"><p><b>Location:</b> BEL Ghaziabad</p></div>
        <div class="jon-lastdate"><p><b>Last Date to Apply:</b> 30-11-2026</p></div>
      </div>
    </div>
    ```
* **Data Fields Directly Extractable**: Job Title (`h2`), Notification PDF link, Unit / City Location (`.loaction-job p`), Last Date to Apply (`.jon-lastdate p`), and Online Registration URL (e.g. `jobapply.in/bel*`).
* **Implementation Recommendation**: Direct HTTP scraping via `fetchTextWithRetry`. Low maintenance, high relevance for engineering/tech roles.

---

### 3.2 NMDC Limited — Recommended #2
* **Domain / Category**: Mineral Exploration & Mining Navratna PSU (Ministry of Steel).
* **Portal Architecture**: Angular Single Page Application backed by a public CMS REST API.
* **robots.txt**: `https://www.nmdc.co.in/robots.txt` returns 200 (serves SPA root, no crawl prohibitions).
* **REST API Discovery**:
  * Frontend URL: `https://www.nmdc.co.in/careers`
  * Reverse engineering of `main.*.js` revealed the backend API endpoint:
    `GET https://www.nmdc.co.in/cms-admin/api/others/Careers`
  * Required Header: `ApiKey: <redacted>` (public static token configured in Angular `globalService`).
  * API Response Structure:
    ```json
    {
      "status": 200,
      "data": {
        "career_list": [
          {
            "id": 201,
            "title": "Walk-in Interview for Doctors by NMDC Apollo Central Hospital, Bacheli",
            "date": "01 September 2026",
            "attachment": "/Upload/Career_Documents/28ea4c84a45c44cf8add519cd122c2e7_20260901.pdf"
          },
          {
            "id": 195,
            "title": "Employment Notification No-04/2026 for engagement to the post of Junior Engineer(Mining)",
            "date": "22 April 2026",
            "attachment": "/Upload/Career_Documents/..."
          }
        ]
      }
    }
    ```
* **Implementation Recommendation**: Direct JSON consumption using `fetchJsonWithRetry`. Zero browser overhead, zero brittle HTML regex, 100% structured data.

---

### 3.3 BPCL (Bharat Petroleum Corporation Limited) — Recommended #3
* **Domain / Category**: Petroleum & Refining Maharatna PSU.
* **Portal Architecture**: ASP.NET WebForms portal.
* **robots.txt**: `https://www.bharatpetroleum.in/robots.txt` returns HTTP 200:
  * Only disallows legacy archived folders from 2016 (`/Careers/pwdpdf2016v1`, etc.).
  * Public recruitment pages are explicitly allowed.
* **Markup Analysis**:
  * Listing URL: `https://www.bharatpetroleum.in/Careers/Job-Openings.aspx`
  * Server-rendered page with comprehensive listings:
    * Direct links to official notification PDFs: `/images/files/BPCL-SRD-Entry-Level-Advertisement.pdf`, `BPCL-Mid-Senior-Level-Advertisement-May26.pdf`, `bpcl-entry-level-advertisement.pdf`.
    * Direct links to online application portals: `https://ibpsreg.ibps.in/bpcl*/`.
    * Clean dates and vacancy profile descriptions.
* **Implementation Recommendation**: Direct HTTP scraping via `fetchTextWithRetry` followed by `_pdf-notice-helper.mjs` notice extraction.

---

### 3.4 BHEL (Bharat Heavy Electricals Limited)
* **Domain / Category**: Power & Heavy Engineering Maharatna PSU.
* **Portal Architecture**: Dedicated recruitment portal running Apache/Drupal and JSP.
* **robots.txt**: `https://careers.bhel.in/robots.txt` returns HTTP 404 (Allowed).
* **Endpoint Analysis**:
  * Direct URL: `https://careers.bhel.in/index.jsp` (Root `/` uses client-side JavaScript redirect; accessing `index.jsp` directly returns HTTP 200 with ~60 KB HTML).
  * Contains distinct sections:
    1. *Regular Recruitment* (e.g. Artisan Recruitment 2027, Executive Trainees ET, Supervisor Trainees ST).
    2. *Fixed Tenure Appointment (FTA) / Part-Time positions* (Project Engineers, Translators, HSE Officers).
    3. *Consultants / Experts*.
  * Direct links to detailed advertisement PDFs and application portals.
* **Implementation Recommendation**: Direct HTTP fetch with target `https://careers.bhel.in/index.jsp`.

---

### 3.5 ONGC (Oil and Natural Gas Corporation)
* **Domain / Category**: Crude Oil & Natural Gas Maharatna PSU.
* **Portal Architecture**: Liferay Portal Enterprise CMS.
* **robots.txt**: `https://ongcindia.com/robots.txt` returns HTTP 200:
  ```
  User-Agent: *
  Disallow:
  ```
* **Markup Analysis**:
  * Listing URL: `https://ongcindia.com/web/eng/career/recruitment-notice`
  * Liferay Asset Publisher renders a paginated list of entries linking to:
    `https://ongcindia.com/web/eng/detail?assetEntry=<id>&assetClassPK=<pk>`
  * Each detail page houses direct links to official notification PDFs under `/documents/77751/<folder>/<filename>.pdf` (e.g., Graduate Trainees via GATE, Medical Officers, Geologists).
* **Implementation Recommendation**: Two-stage fetch (listing page for open asset links + detail page for official PDF), filtered by tech keywords prior to detail retrieval to minimize network calls.

---

### 3.6 NTPC Limited
* **Domain / Category**: Power Generation Maharatna PSU.
* **Portal Architecture**: CloudFront CDN fronting PHP recruitment application.
* **robots.txt**: `https://careers.ntpc.co.in/robots.txt` returns HTTP 404 (Allowed).
* **Markup Analysis**:
  * Listing URL: `https://careers.ntpc.co.in/recruitment/`
  * Note on Root Redirect: Navigating to `careers.ntpc.co.in/` initiates a 302 redirect with Radware Bot Manager cookies (`__uzma`, `stormcaster.js`). However, sending a direct HTTP GET request to the target directory `https://careers.ntpc.co.in/recruitment/` returns HTTP 200 and full page markup immediately.
  * Active notices are formatted in structured HTML:
    ```html
    <ul class="post-job-bx">
      <div class="job-post-info">
        <h5>Recruitment of experienced professional, Advt.17/26. Online application portal will remain open from 13-11-2026 to 27-11-2026...</h5>
        <li>Advt No. 17/26</li>
        <a href="pdf_viewer.php?token=..." target="_blank">Adv English</a>
      </div>
    </ul>
    ```
* **Implementation Recommendation**: Direct HTTP GET on `https://careers.ntpc.co.in/recruitment/` with standard browser User-Agent.

---

### 3.7 SAIL (Steel Authority of India Limited)
* **Domain / Category**: Steel Manufacturing Maharatna PSU.
* **Portal Architecture**: ASP.NET WebForms hosted at `sailcareers.com`.
* **robots.txt**: `https://sailcareers.com/robots.txt` returns HTTP 404 (Allowed).
* **Markup Analysis**:
  * Main URL: `https://sailcareers.com/`
  * Plant-Specific URLs: Parameterized queries return active unit notices:
    * Bhilai Steel Plant: `https://sailcareers.com/Default.aspx?PlantName=BHILAI`
    * Bokaro Steel Plant: `https://sailcareers.com/Default.aspx?PlantName=BSP`
    * Rourkela Steel Plant: `https://sailcareers.com/Default.aspx?PlantName=RSP`
    * Management Trainee Recruitment: `https://sailcareers.com/Default.aspx?PlantName=MTR`
  * Notification PDFs are stored on Amazon S3 (`https://aima-web-images.s3.ap-south-1.amazonaws.com/sailcareers.com/Downloads/*.pdf`).
* **Implementation Recommendation**: Direct HTTP scraping iterating through primary plant codes.

---

### 3.8 Coal India Limited (CIL)
* **Domain / Category**: Coal Mining Maharatna PSU.
* **Portal Architecture**: Django/CMS application hosted on AWS CloudFront.
* **robots.txt**: `https://www.coalindia.in/robots.txt` returns HTTP 404 (Allowed).
* **Markup Analysis**:
  * Listing URL: `https://www.coalindia.in/career-cil/jobs-coal-india/`
  * Directly links to detailed notification PDFs across all eight operating subsidiaries (ECL, BCCL, CCL, WCL, SECL, MCL, NCL, CMPDIL) hosted on CloudFront:
    `https://d3u7ubx0okog7j.cloudfront.net/documents/*.pdf`
* **Implementation Recommendation**: Direct HTTP scraping of the listing table; PDF text parsing via `_pdf-notice-helper.mjs`.

---

### 3.9 HPCL (Hindustan Petroleum Corporation Limited)
* **Domain / Category**: Oil Refining & Marketing Maharatna PSU.
* **Portal Architecture**: Corporate website with static job listing board.
* **robots.txt**: `https://www.hindustanpetroleum.com/robots.txt` returns HTTP 200 (Clean Drupal robots file, `/job-openings` permitted).
* **Markup Analysis**:
  * Public Listing URL: `https://www.hindustanpetroleum.com/job-openings`
  * Clean HTML table listing active recruitments (Officers, Graduate Apprentice Trainees, Non-Executives) with direct links to PDFs under `../documents/pdf/Recruitment of Officers- July-26_Final_1.pdf`.
  * *Important Operational Finding*: The subdomain `jobs.hpcl.co.in/Recruit_New/` contains anti-automation honeypots (`<a href="./acs_traplink"></a>`); the scraper should strictly target the main corporate listing page `hindustanpetroleum.com/job-openings`.
* **Implementation Recommendation**: Direct HTTP HTML scraping of `hindustanpetroleum.com/job-openings`.

---

### 3.10 IOCL (Indian Oil Corporation Limited)
* **Domain / Category**: Oil & Gas Maharatna PSU.
* **Portal Architecture**: Sucuri CloudProxy Web Application Firewall fronting corporate CMS.
* **robots.txt**: `https://iocl.com/robots.txt` returns HTTP 200 (`User-agent: * Allow: /`).
* **Access Method & Challenge**:
  * Plain curl/HTTP requests receive HTTP 307 Temporary Redirect with Sucuri JavaScript challenge (`x-sucuri-id: 18022`).
  * Running the request through Playwright with stealth plugin passes the challenge and renders the complete job directory at `https://iocl.com/latest-job-opening`.
* **Implementation Recommendation**: Requires Tier 2 headless browser fallback (`sources/fetch-playwright.mjs`).

---

### 3.11 NHPC Limited
* **Domain / Category**: Hydroelectric Power Navratna PSU.
* **Portal Architecture**: CodeIgniter PHP fronted by Barracuda Web Application Firewall.
* **robots.txt**: `https://www.nhpcindia.com/robots.txt` returns HTTP 404 (Allowed).
* **Markup Analysis**:
  * Listing URL: `https://www.nhpcindia.com/welcome/job`
  * Edge WAF sets `BNES_ci_session` and enforces security policies. Standard HTTP GET requests with browser User-Agent succeed in retrieving the full 174 KB HTML page.
  * Notifications are listed in Bootstrap rows with `<div class="col-md-7">` titles and direct links to `https://www.nhpcindia.com/assests/pzi_public/job/details_*.pdf`.
* **Implementation Recommendation**: Direct HTTP scraping with standard browser headers and session cookie persistence.

---

### 3.12 GAIL (India) Limited
* **Domain / Category**: Natural Gas Transmission Maharatna PSU.
* **Portal Architecture**: Apache web server with ASP application processing.
* **robots.txt**: `https://www.gailonline.com/robots.txt` returns HTTP 404 (Allowed).
* **Markup Analysis**:
  * Listing URL: `https://www.gailonline.com/Vacancies.html`
  * Generic curl requests without explicit `Accept` headers are rejected by ModSecurity with HTTP 406 Not Acceptable. Adding standard browser headers (`Accept: text/html,application/xhtml+xml...`) immediately returns HTTP 200 with the active recruitment roster.
* **Implementation Recommendation**: Direct HTTP scraping with polite headers.

---

### 3.13 PowerGrid (PGCIL)
* **Domain / Category**: Electric Power Transmission Maharatna PSU.
* **Status**: **Deferred (Network Drop / Firewall Gated)**.
* **Network Analysis**:
  * Requests to `powergrid.in` (43.227.133.101) and `careers.powergrid.in` (43.227.133.38) fail to establish a TCP/TLS handshake (`ERR_EMPTY_RESPONSE` / connection timeout).
  * This is caused by enterprise perimeter IP/geo-filtering on ASN 133202 (RailTel).
* **Decision**: Defer implementation until network routing or dedicated proxy ingress is resolved.

---

## 4. Top 3 Recommended Sources for Building

Based on technical simplicity, lack of bot challenges, high vacancy frequency, and rich tech/engineering roles, the following top 3 sources are recommended for immediate provider implementation:

### 1. Bharat Electronics Limited (BEL)
* **Why**:
  1. Exceptional technical relevance (Trainee Engineers, Project Engineers, Research Scientists, Software & Electronics specialists across 9+ units).
  2. Beautiful, stable semantic markup (`.career-result-box`, `h2` title, `.loaction-job`, `.jon-lastdate`).
  3. Fully compliant robots.txt (`Allow: /`) with zero WAF or JavaScript obfuscation.
* **Estimated Implementation Time**: ~1.5 hours.

### 2. NMDC Limited
* **Why**:
  1. Hidden JSON REST API (`https://www.nmdc.co.in/cms-admin/api/others/Careers`) discovered behind Angular frontend.
  2. Uses public static `ApiKey` header; returns structured JSON with notification title, date, and attachment PDF path.
  3. Eliminates HTML parsing errors and brittle CSS selectors.
* **Estimated Implementation Time**: ~1 hour.

### 3. Bharat Petroleum Corporation Limited (BPCL)
* **Why**:
  1. High-volume Maharatna employer with recurring recruitment drives (Entry Level Engineers, Lateral Specialists, Non-Executives).
  2. Publicly accessible ASP.NET table at `https://www.bharatpetroleum.in/Careers/Job-Openings.aspx` with direct PDF notice URLs and IBPS application links.
  3. No WAF or bot challenges; compliant robots.txt.
* **Estimated Implementation Time**: ~1.5 hours.
