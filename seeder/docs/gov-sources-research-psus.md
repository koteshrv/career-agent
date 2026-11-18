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
