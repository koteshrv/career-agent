# India Job-Source Providers Evaluation & Implementation Report

This document records the evaluation, legitimacy assessment (robots.txt and Terms of Use), feasibility verification (plain polite HTTP testing), and implementation status for India-focused HRMS/ATS and job board providers in `career-agent-seeder`.

---

## 1. Summary of Classifications

| Provider | Classification | Status | Rationale |
| :--- | :--- | :--- | :--- |
| **greytHR** (`greythr`) | **(a) Public JSON endpoint** | **Implemented** | Open JSON endpoints on tenant subdomains (`POST /hire/api/career/published_jobs/`), `robots.txt` allows, clean plain HTTP, unpaginated full job payloads with descriptions. |
| **HerKey** (`herkey`) | **(a) Public JSON endpoint** | **Implemented** | Public anonymous JWT session generation (`GET /api/v1/herkey/generate-session`) + candidate job search API (`/api/v1/herkey/jobs/es_candidate_jobs`), `robots.txt` allows `/jobs/`, clean plain HTTP. |
| **Hirist** (`hirist`) | **(a) Public JSON endpoint** | **Implemented** | Public JSON API (`GET https://gladiator.hirist.tech/job/category/` with `version: 2`), `robots.txt` specifies `Crawl-delay: 10` and allows jobs, terms state public listing knowledge, clean plain HTTP. |
| **TriNet Hire** (`trinethire`) | **(a) Public HTML endpoint** | **Implemented (Engine)** | Public server-rendered HTML table (`/companies/<id>/jobs`), `robots.txt` has no active disallow, plain HTTP passes. Note: US PEO with US clients; zero native Indian companies identified. |
| **iSmartRecruit** (`ismartrecruit`) | **(b) WAF challenge / Terms prohibition** | **Documented only** | Listing grid works, but every posting detail page (`/jobDescription?x=...`) is intercepted by Cloudflare Turnstile Managed Challenge (403 WAF); Terms of Use explicitly forbid copying/accessing services without written permission. |
| **Instahyre** (`instahyre`) | **(b) Cloudflare WAF challenge** | **Documented only** | Search API answers, but individual posting detail pages (`/job-.../`) trigger Cloudflare Managed Challenge (403 Turnstile / WAF) on all plain HTTP clients. Bypassing requires browser impersonation, violating anti-bot guidelines. |
| **Cutshort** (`cutshort`) | **(b) robots.txt disallow / Dedicated feed** | **Documented only** | `cutshort.io` `robots.txt` explicitly disallows job paths (`/view/j/`, `/vj/`, `/*?job_listing`). Freehire ingestion relied on a custom partner syndication S3 XML with partner UTMs (`utm_source=freehire-feed`), not an open public crawl. |
| **Shine** (`shine`) | **(b) robots.txt disallow** | **Documented only** | `shine.com/robots.txt` explicitly disallows `/api/*` (`Disallow: /api/*`). Crawling raw HTML requires mass sitemap hydration (>220k postings) without API clearance. |
| **Naukri** (`naukri`) | **(b) Akamai WAF / Captcha** | **Documented only** | Every path is tarpitted/blocked by Akamai WAF (HTTP/2 stream protocol error 92, resets/hangs, 403 Access Denied, 406 recaptcha required). Requires spoofed Android app User-Agent (`okhttp/4.9.0`) and rotating residential proxies to bypass. |
| **Salary INR** (`salary_inr`) | **Helper utility** | **N/A** | Go helper (`inrSalary`) for parsing Indian salary labels ("₹12L - ₹18L", "12-18 Lacs P.A."), not a provider or board. |
| **Jumpit** (`jumpit`) | **Non-India (Korea)** | **N/A** | South Korean tech career platform (`saramin.co.kr`, Seoul/Hangul). Not India-relevant. |
| **Tech in Asia** (`techinasia`) | **Non-India (SE Asia)** | **N/A** | Southeast Asian job index (Indonesia/Singapore, IDR/SGD). Not India-focused. |

---

## 2. Per-Site Detailed Analysis

### 2.1 greytHR (`greythr`) — Implemented
* **Architecture:** greytHR is an HRMS and payroll platform widely adopted by Indian SMEs and startups. The Hire module provides public career portals at `https://<tenant>.greythr.com/hire/jobs/`.
* **robots.txt:** `https://www.greythr.com/robots.txt` specifies `User-agent: * Allow: /`. Tenant subdomains redirect `/robots.txt` to the `/uas/` employee login portal.
* **Terms of Use:** Standard terms with no prohibition against indexing public job listings.
* **Endpoints:**
  * Listing: `POST https://<tenant>.greythr.com/hire/api/career/published_jobs/` (body `{}`). Unpaginated array in `data[]` containing full job postings with sanitized HTML descriptions.
  * Categories: `GET https://<tenant>.greythr.com/hire/api/greythr/emp-category/` maps internal category IDs (e.g. `"519"`) to tenant location names (`"KARAIKUDI"`, `"Bengaluru"`, `"Chennai"`).
  * Company Details: `GET https://<tenant>.greythr.com/hire/api/career/get_company_details/` provides employer legal name and branding.
* **Verified Real Hiring Indian Companies:**
  1. `Specsmakers Opticians` (`specsmakershrm.greythr.com`): 185 active jobs verified.
  2. `Greytip Software` (`greytip.greythr.com`): 32 active jobs verified.
  3. `Jobin and Jismi` (`jobinandjismi.greythr.com`): 17 active jobs verified.
  4. `KS Bakers` (`ksbakers.greythr.com`): 14 active jobs verified.
  5. `Infocareer` (`infocareer.greythr.com`): 4 active jobs verified.
  6. `Aukera Jewellery` (`aaryak.greythr.com`): 1 active job verified.

---

### 2.2 HerKey (`herkey`) — Implemented
* **Architecture:** Women and diversity-focused Indian job portal (formerly JobsForHer).
* **robots.txt:** `https://www.herkey.com/robots.txt` declares `User-agent: * Allow: /`, explicitly allowing `/jobs/`. `api-prod.herkey.com/robots.txt` returns 404 (unrestricted).
* **Terms of Use:** Standard user terms for public recruitment platform.
* **Endpoints:**
  * Session token: `GET https://api-prod.herkey.com/api/v1/herkey/generate-session` generates anonymous JWT token in `body.session_id`.
  * Listing: `GET https://api-prod.herkey.com/api/v1/herkey/jobs/es_candidate_jobs?page_no=<n>&page_size=<size>` with header `Authorization: Token <session_id>`. Returns active openings across India with structured metadata (`work_mode`, `location_name`, `created_on`, etc.).
  * Posting detail: `GET https://api-prod.herkey.com/api/v1/herkey/jobs/jobs/<id>` is public and keyless.

---

### 2.3 Hirist (`hirist`) — Implemented
* **Architecture:** Dedicated technology recruitment portal in India operated by Info Edge (`gladiator.hirist.tech`).
* **robots.txt:** `https://www.hirist.tech/robots.txt` allows job listings, disallows admin/backend paths, and requests `Crawl-delay: 10`.
* **Terms of Use:** Section 13 explicitly states: *"All information intimated by the recruiter and displayed by Info Edge (India) Limited on hirist.tech becomes public knowledge"*.
* **Endpoints:**
  * Listing: `GET https://gladiator.hirist.tech/job/category/?categoryId=<id>&page=<p>&size=<size>` with header `version: 2`. Returns jobs partitioned by tech categories (1–17) with structured company, title, salary ranges (LPA), locations, and timestamps.
  * Posting detail: `GET https://gladiator.hirist.tech/job/detail?jobcode=<id>` with header `version: 2`.

---

### 2.4 TriNet Hire (`trinethire`) — Implemented (Engine)
* **Architecture:** Multi-tenant career board hosted at `https://app.trinethire.com/companies/<id>-<slug>/jobs`.
* **robots.txt:** `User-agent: * Disallow: /` is commented out; bot blocklist covers select named scrapers.
* **Feasibility:** Plain HTTP GET returns clean HTML table with `<tr class="job">`.
* **India Status:** TriNet is a US Professional Employer Organization (PEO). Client boards are US employers (Automox, Adaptation, etc.). No active native Indian employers were found on the platform. The module is implemented for engine capability, but no Indian boards are added to additions.

---

### 2.5 iSmartRecruit (`ismartrecruit`) — Classified (b)
* **Architecture:** Multi-tenant applicant tracking system (`app.ismartrecruit.com/openJobWebsite?tenantId=<token>`).
* **Feasibility & Bot Protection:** The listing grid page loads without authentication, but every posting detail page (`https://app.ismartrecruit.com/jobDescription?x=...`) is strictly gated behind Cloudflare Turnstile / Managed Challenge (HTTP 403 "Just a moment...").
* **Terms of Use:** Section 1 explicitly states: *"You agree not to reproduce, duplicate, copy, sell, resell or exploit any portion of the Service, use of the Service, or access to the Service without the express written permission of iSmartRecruit."*
* **Decision:** Do not implement. Detail pages cannot be fetched without WAF evasion/captcha solving.

---

### 2.6 Instahyre (`instahyre`) — Classified (b)
* **Architecture:** Indian tech hiring platform (`instahyre.com`).
* **Feasibility & Bot Protection:** The search API (`/api/v1/job_search`) responds, but all individual posting URLs (`https://www.instahyre.com/job-.../`) return Cloudflare Managed Challenge (HTTP 403 Turnstile).
* **Reference Note:** Freehire previously noted that scraping required headless browser impersonation via Scrapling.
* **Decision:** Do not implement. Automated fetching of job descriptions requires bypassing Cloudflare WAF, violating operational constraints.

---

### 2.7 Cutshort (`cutshort`) — Classified (b)
* **Architecture:** Indian talent platform (`cutshort.io`).
* **robots.txt:** Explicitly disallows public job listings: `Disallow: /view/j/`, `Disallow: /vj/`, `Disallow: /*?job_listing`.
* **Feed Analysis:** Freehire fetched jobs from an Amazon S3 XML bucket (`cutshort-job-feed-data.s3.ap-southeast-1.amazonaws.com/jobs_data_for_freehire.xml`) configured with custom freehire UTM parameters (`utm_source=freehire-feed`).
* **Decision:** Do not implement. Public website disallows scraping via `robots.txt`, and the S3 feed is a dedicated partner syndication document.

---

### 2.8 Shine (`shine`) — Classified (b)
* **Architecture:** Indian job portal operated by HT Media (`shine.com`).
* **robots.txt:** Explicitly declares `Disallow: /api/*`.
* **Decision:** Do not implement. The structured API endpoint is prohibited by `robots.txt`.

---

### 2.9 Naukri (`naukri`) — Classified (b)
* **Architecture:** India's largest job portal (`naukri.com`).
* **Feasibility & Bot Protection:** Akamai WAF aggressively blocks direct connections: HTTP/2 connections are immediately reset with `PROTOCOL_ERROR` (code 92), HTTP/1.1 requests hang or return 403/406 "recaptcha required".
* **Reference Note:** Freehire required spoofing the internal Android app User-Agent (`okhttp/4.9.0`) and tunneling through rotating residential proxies.
* **Decision:** Do not implement. Violates bot protection policies (no WAF evasion, no captcha solving, no proxy rotation).

---

## 3. Verified Board Additions (`additions-new-india.json`)

The verified board additions file has been written to `additions-new-india.json` with 8 curated entries covering all verified (a) providers:
* 6 real hiring Indian companies on greytHR Hire with confirmed live jobs (>0).
* 2 major India job platforms (HerKey and Hirist).
