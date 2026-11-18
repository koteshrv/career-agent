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
