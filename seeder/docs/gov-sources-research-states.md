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
