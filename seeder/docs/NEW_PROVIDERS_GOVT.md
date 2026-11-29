# Indian Government & PSU Recruitment Notice Providers

This document specifies the architecture, compliance findings, provider implementations, and benchmark results for Indian Government, Public Sector Undertaking (PSU), and Public Sector Bank recruitment notice providers in `career-agent-seeder`.

---

## 1. Recruitment Notice Model & Ingestion Architecture

In central government, PSU, and public bank hiring across India, vacancies are officially promulgated as **Recruitment Notices** (Detailed Advertisements / Employment Notifications / Gazetted Orders) rather than modern private-sector ATS job feeds.

### 1.1 Notice as a Job Post
Each extracted notice maps directly into the standard `Job` currency:
* **`title`**: Role headline including post count and advertisement number (e.g. `Recruitment of Specialist Cadre Officer on Regular Basis (Advt. No. CRPD/SCO/2026-27/29) (50 posts)`).
* **`company`**: The hiring Ministry, Commission, PSU, or Bank (e.g. `Staff Selection Commission (SSC)`, `State Bank of India`, `Council of Scientific & Industrial Research (CSIR)`).
* **`url`**: Canonical URL to the official notice PDF (e.g. `/writereaddata/*.pdf` or `/api/attachment/...`), serving as the persistent deduplication key.
* **`location`**: Designated jurisdiction (`India` or host centre/city).
* **`postedAt`**: Official publication epoch timestamp (UTC midnight).
* **`closingAt`**: Application deadline / last submission date epoch timestamp.
* **`postsCount`**: Total number of vacancies/posts identified from notice text or headline metadata.
* **`description`**: Structured metadata summary concatenated with the full digital text extracted from the notice PDF.

### 1.2 Pipeline Protections & Politeness Rules
All notice providers adhere to strict automated scraping courtesy standards:
* **Robots.txt & Terms Pre-Check**: Every site is surveyed for `robots.txt` and Terms of Use. Where automated access is challenged by CAPTCHA, WAF (Akamai, Cloudflare, F5 BIG-IP ASM), or IP/session gating, the crawler **stops immediately** and marks the source **blocked, respected** with zero evasion attempts.
* **Descriptive User-Agent**: Every request carries the shared bot signature:
  `Mozilla/5.0 (compatible; career-agent/1.0; +https://github.com/koteshrv/career-agent)`
* **Polite Pacing**: Inter-request delay between 3,000 ms and 5,000 ms enforced via `pace(ctx)` before every external request and PDF fetch.
* **PDF Size Capping**: Hard ceiling of **15 MB** (`15 * 1024 * 1024` bytes). Requests inspect `content-length` and stream sizes, aborting immediately if a file exceeds the ceiling.
* **Persistent URL Hash Disk Caching**: Full notice text and metadata are cached by `sha256(canonicalUrl)` in `.data/pdf_cache/`. Unchanged notices are never re-downloaded or re-parsed.
* **Extraction Fallback**: Text is extracted using `pdftotext -layout <file> -`. If a notice PDF is scanned image-only and OCR is unavailable, the pipeline preserves title, link, and metadata (partial success accepted without dropping the notice).
* **Per-Run Budgeting**: Capped by entry field `max_notices` (default 50; reduced to ≤3 during health check probes).

---

## 2. Evaluation of Target Sites (In Order)

### 2.1 Employment News (`employmentnews.gov.in`)
* **Category**: Central Government Weekly Publication (Ministry of Information & Broadcasting)
* **Status**: **Implemented & Verified** (`employmentnews.mjs`, provider id: `employmentnews`)
* **robots.txt**: HTTP 404 (Allowed).
* **Terms of Use**: Public notice publication with no prohibition on indexing job advertisements.
* **Endpoint**: `https://employmentnews.gov.in/NewEmp/MoreContentS.aspx?n=WebAdvertisement`
* **Markup Analysis**: Stable ASP.NET WebForms table (`#ContentPlaceHolder1_RepEditorial`) containing weekly advertisement notices across defence academies, IITs, IIMs, and central ministries.
* **PDF Extraction**: Web advertisement clippings link to `https://employmentnews.gov.in/writereaddata/<id>.pdf`. Scanned print snippets return partial text via `pdftotext`, cleanly handled with title/org/issue date fallbacks.
* **Measured Notice Count**: 27 active weekly notices.

---

### 2.2 Union Public Service Commission (`upsc.gov.in`)
* **Category**: Constitutional Central Recruiting Body
* **Status**: **Blocked, Respected (Akamai Edge WAF)**
* **robots.txt**: HTTP 403 Forbidden (`Reference #18.5166c917.1794656915.37b908b9`).
* **Bot Challenge & Feasibility**:
  - Requesting `https://www.upsc.gov.in/robots.txt` or `/recruitment/recruitment-advertisement` with the descriptive bot User-Agent is immediately rejected by Akamai Edge WAF with HTTP 403 Access Denied.
* **Decision**: **STOP. Blocked, respected.** No WAF evasion, IP tunneling, or header manipulation permitted under operational policy.

---

### 2.3 Staff Selection Commission (`ssc.gov.in`)
* **Category**: Central Government Recruiting Agency (Group B & C)
* **Status**: **Implemented & Verified** (`ssc-notices.mjs`, provider id: `ssc-notices`)
* **robots.txt**: HTTP 404 (nginx) / Allowed.
* **Terms of Use**: Open government portal.
* **Endpoint**:
  `https://ssc.gov.in/api/general-website/portal/notice-boards?page=1&limit=20&key=createdAt&order=DESC&isPaginationRequired=true&isAttachment=true&language=english&attributes=id,headline,contentType,startDate,endDate,language,createdAt`
* **Markup & Data Structure**: Clean official REST API returning JSON records with `headline`, `createdAt`, `startDate`, `endDate`, and `attachments[]`.
* **PDF Extraction**: Attachments download from `https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/*`. Full digital text extracted via `pdftotext` (e.g. 1.5 KB to 18 KB text per notice).
* **Measured Notice Count**: 20 active notices per page (>100 active notices in portal index).

---

### 2.4 Railway Recruitment Boards / Indian Railways (`rrb.indianrailways.gov.in`, `rrbapply.gov.in`)
* **Category**: Ministry of Railways (Government of India)
* **Status**: **Blocked, Respected (F5 BIG-IP ASM WAF / SSL Mismatch)**
* **robots.txt & WAF Findings**:
  - `https://rrb.indianrailways.gov.in/robots.txt`: Intercepted by F5 BIG-IP ASM WAF:
    `<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.<br><br>Your support ID is: 3113670705741248547</body></html>`
  - Regional RRB domains (`rrbcdg.gov.in`, `rrbchennai.gov.in`, `rrbmumbai.gov.in`): SSL certificate mismatch (`CN=*.indianrailways.gov.in`).
  - Query endpoints (`/getdata?loc=chandigarh&cenum=01/2026...`): Intercepted and rejected by F5 BIG-IP ASM.
  - Main portal `https://indianrailways.gov.in/`: Returns HTTP 403 Forbidden to bot User-Agents.
* **Decision**: **STOP. Blocked, respected.**

---

### 2.5 Institute of Banking Personnel Selection (`ibps.in`)
* **Category**: Autonomous Public Sector Bank Recruiting Body
* **Status**: **Implemented & Verified** (`ibps-notices.mjs`, provider id: `ibps-notices`)
* **robots.txt**: HTTP 404 (Allowed).
* **Terms of Use**: Public banking recruitment announcements.
* **Endpoint**: `https://www.ibps.in/crp-updates/`
* **Transport Note**: Server nginx responds via TLSv1.2; requests enforce `maxVersion: 'TLSv1.2'` to prevent OpenSSL session ticket renegotiation resets.
* **PDF Extraction**: Detailed digital notification PDFs (`Detailed-Notification_CRP-PO-XVI...pdf`, `CRP-SPL-XVI...pdf`) downloaded from `/wp-content/uploads/`. Rich digital text (up to ~38 KB text per advert) extracted cleanly via `pdftotext`.
* **Measured Notice Count**: 16 active notices.

---

### 2.6 State Bank of India (`sbi.co.in/web/careers` -> `sbi.bank.in/web/careers`)
* **Category**: India's Largest Public Sector Bank (CRPD)
* **Status**: **Implemented & Verified** (`sbi-notices.mjs`, provider id: `sbi-notices`)
* **robots.txt**: Allowed (`Disallow:`).
* **Terms of Use**: Public banking career notices.
* **Endpoint**: `https://sbi.bank.in/web/careers/current-openings`
* **Enhancement over legacy sbi.mjs**: The legacy `sbi.mjs` was an ATS-style post scraper that omitted full notice downloading. `sbi-notices.mjs` downloads the official multi-page detailed advertisement PDFs from `/documents/77530/...pdf`, extracts complete digital text via `pdftotext` (38,909 characters per notice), caches by URL hash, and extracts post counts, categories, and deadlines.
* **Measured Notice Count**: 5–15 open recruitment notices across SCO, PO, and JA cadres.

---

### 2.7 India Post GDS (`indiapostgdsonline.gov.in`)
* **Category**: Department of Posts (Ministry of Communications)
* **Status**: **Blocked / Inaccessible (Upstream Server Outage)**
* **robots.txt**: HTTP 200 (`User-agent: * Allow: /`).
* **Feasibility & Outage Analysis**:
  - The frontend page `https://indiapostgdsonline.gov.in/` is reachable.
  - However, every official notification, annexure, and document verification PDF links to the Centre for Excellence in Postal Technology (CEPT) document server: `https://indiapostgdsonline.cept.gov.in/Notifications1/*.pdf`.
  - CEPT server consistently returns **HTTP 503 Service Unavailable** (`server: Microsoft-HTTPAPI/2.0`).
  - The main website `/vacancies` route uses Next.js App Router and holds no server-rendered vacancy tables.
* **Decision**: **STOP. Inaccessible / respected.**

---

### 2.8 Council of Scientific & Industrial Research (`csir.res.in`)
* **Category**: Central Ministry / PSU Research Network (Ministry of Science & Technology)
* **Status**: **Implemented & Verified** (`csir-notices.mjs`, provider id: `csir-notices`)
* **robots.txt**: HTTP 200 (Clean Drupal robots.txt, `/career-opportunities/recruitment` explicitly allowed).
* **Terms of Use**: Open central government research hiring portal.
* **Endpoint**: `https://www.csir.res.in/en/career-opportunities/recruitment`
* **Markup Analysis**: Structured HTML table with Sl No, Title, Advertisement No, Last Date, Details link, and Download PDF link.
* **PDF Extraction**: Digital PDFs downloaded from `https://www.csir.res.in/sites/default/files/*.pdf`, text extracted via `pdftotext`, post counts and deadlines parsed.
* **Measured Notice Count**: 4 active national recruitment advertisements.

---

## 3. Summary of Live Ingest Benchmark

| Target Source | Provider ID | robots.txt / WAF Status | Live Status | Measured Notices | PDF Text Extracted |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Employment News** | `employmentnews` | 404 (Allowed) | **Active** | 27 notices | Title + link (scanned image PDF) |
| **UPSC** | — | 403 (Akamai WAF) | **Blocked, respected** | 0 (No evasion) | N/A |
| **SSC** | `ssc-notices` | 404 (Allowed) | **Active** | 20 per page (>100 total) | Full text (pdftotext) |
| **RRB / Railways** | — | F5 ASM "Request Rejected" / SSL error | **Blocked, respected** | 0 (No evasion) | N/A |
| **IBPS** | `ibps-notices` | 404 (Allowed) | **Active** | 16 notices | Full text (pdftotext) |
| **SBI Careers (CRPD)** | `sbi-notices` | Allowed (`Disallow:`) | **Active** | 5–15 open notices | Full text (38 KB+ pdftotext) |
| **India Post GDS** | — | CEPT server HTTP 503 | **Inaccessible, respected**| 0 (Outage) | N/A |
| **CSIR** | `csir-notices` | 200 (Allowed) | **Active** | 4 notices | Full text (pdftotext) |

---

## 4. Test Suite Execution

All newly authored providers and helper modules are covered by offline unit tests with real HTML/JSON fixtures in `tests/providers/`:

```bash
node --test tests/providers/pdf-notice-helper.test.mjs \
            tests/providers/employmentnews.test.mjs \
            tests/providers/ssc-notices.test.mjs \
            tests/providers/ibps-notices.test.mjs \
            tests/providers/sbi-notices.test.mjs \
            tests/providers/csir-notices.test.mjs
```

**Results**: 20 tests pass with 0 failures across all 6 test suites.

---

## 5. Additions File (`additions-new-govt.json`)

The additions file `additions-new-govt.json` includes 5 production-ready provider definitions:
1. `Employment News` (`provider: employmentnews`)
2. `Staff Selection Commission` (`provider: ssc-notices`)
3. `Institute of Banking Personnel Selection` (`provider: ibps-notices`)
4. `State Bank of India (CRPD)` (`provider: sbi-notices`)
5. `Council of Scientific & Industrial Research` (`provider: csir-notices`)

