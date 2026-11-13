# Provider Analysis & Verification: Shine.com & Cutshort

This document records the compliance, robots.txt, Terms of Service, anti-bot behavior, and syndication feed analysis for **Shine.com** and **Cutshort.io**, along with implementation details for the permitted provider.

---

## 1. Executive Summary

| Target | Status | Decision | Key Rationale |
| :--- | :--- | :--- | :--- |
| **Shine.com** (`shine`) | **Allowed & Implemented** | **Implement provider** (`sources/providers/shine.mjs`) | Permitted via public XML sitemaps declared in `robots.txt` + public page schema.org `JobPosting` JSON-LD. Terms of Service explicitly permit crawling *"as permitted by robots.txt"*. Strict exclusion of `/jobs/1*`, `/jobs/9*`, and `/jobs/jobs/`. Enforces >= 3s crawl delay and 300 job per-run budget. |
| **Cutshort** (`cutshort`) | **Prohibited** | **Do Not Implement** (Document Only) | Strict scraping prohibitions in Terms of Service ("You may not use any automated process or service to access..."). `robots.txt` disallows core job endpoints (`/view/j/`, `/vj/`, `/*?job_listing`). No public third-party syndication feed exists (the legacy S3 bucket was a private partner export for Freehire). |

---

## 2. Shine.com (`shine`)

### 2.1 robots.txt Analysis
* **URL**: `https://www.shine.com/robots.txt` (HTTP/2 200 OK)
* **Declared Directives**:
  ```text
  User-agent: *
  Disallow: /myshine/
  Allow: /myshine/login/
  Disallow: /*?type=amp
  Disallow: /*/disclaimer
  Disallow: /jobs/jobs/
  Disallow: /job-search/simple/
  Disallow: /course/*
  Disallow: /jobs/1*
  Disallow: /jobs/9*
  Disallow: /['blog/*
  Disallow: /api/*
  Disallow: /job-search/*?jd_cname=*
  Disallow: /job-search/similar/?jobid=*
  Disallow: /blog/category/live-blog?*
  Disallow: /blog/tags/*
  Disallow: /*?rect=*
  Disallow: /1198510/
  Disallow: /*?*vendorid=*
  Disallow: /featuredcompanystats/
  Disallow: /lookup/
  Disallow: /job-search/similar/
  Disallow: /unsubscribe/
  Disallow: */?akamai_redirect=1*
  Sitemap: https://www.shine.com/index-all-sitemap.xml
  ...
  ```
* **Critical Rule Interpretations**:
  1. `Disallow: /api/*`: Prohibits accessing internal or mobile REST APIs directly.
  2. `Disallow: /jobs/1*`: In RFC 9309, matches any path starting with `/jobs/1`. This disallows legacy numeric IDs (e.g. `/jobs/1000234`) and job title slugs that start with digit "1" (e.g. `/jobs/1st-line-noc-engineer/...`, `/jobs/1-linux-admin/...`). In testing across 10,000 sitemap URLs, ~3 URLs matched this pattern and must be excluded.
  3. `Disallow: /jobs/9*`: Matches any path starting with `/jobs/9` (e.g. titles starting with "9" or legacy numeric IDs). Must be excluded.
  4. `Disallow: /jobs/jobs/`: Matches recursive navigation paths.
  5. `Sitemap: https://www.shine.com/index-all-sitemap.xml`: Declares 21 public job sitemaps (`all_jd_sitemap.xml`, `all_jd_1_sitemap.xml` ... `all_jd_20_sitemap.xml`), containing >200,000 active job postings. All sitemap URLs are located under `/sitemaps/`, which is fully allowed by robots.txt.

### 2.2 Terms of Service Analysis
* **URL**: `https://www.shine.com/termsandconditions` (HT Media Limited)
* **Explicit robots.txt Safe Harbor Clause**:
  > *"You shall not use any “deep-link”, “page-scrape”, robot, spider, crawler or similar tool to access, copy or monitor any portion of the Platform or to reproduce/circumvent the navigational structure or presentation of the Platform/Content, or to obtain materials not purposely made available through the Platform, **except as permitted by robots.txt or with our prior written consent**."*
* **Compliance Assessment**:
  The terms provide an explicit exception permitting automated tools operating within the boundaries established by `robots.txt`. By restricting discovery exclusively to public XML sitemaps declared in `robots.txt` and filtering out all `Disallow:` patterns, operation remains within the contractual bounds.

### 2.3 Technical Feasibility & Anti-Bot Verification
* **Network & WAF**:
  - Plain polite HTTP GET requests using standard headers answer with `HTTP/2 200 OK` in ~350–400 ms.
  - No Akamai Bot Manager challenge, Cloudflare Turnstile, or CAPTCHA encountered on sitemaps or public posting pages.
* **Payload Structure**:
  - Public job detail pages (`https://www.shine.com/jobs/<slug>/<company>/<id>`) embed standardized schema.org `JobPosting` metadata in `<script type="application/ld+json">`.
  - Structured fields include `title`, `hiringOrganization.name`, `jobLocation` (Place / PostalAddress with `addressLocality`, `addressRegion`, `addressCountry`), `datePosted`, `validThrough`, `employmentType`, and full text `description`.

### 2.4 Implementation Architecture (`shine`)
* **Provider File**: [`sources/providers/shine.mjs`](file://~/career-agent-seeder/sources/providers/shine.mjs)
* **Sitemap Index Discovery**:
  - Fetches `https://www.shine.com/index-all-sitemap.xml`.
  - Filters for `all_jd_(\d+)?_sitemap.xml` and sorts descending by numeric index (`all_jd_20` is processed first, followed by `all_jd_19`, etc.), ensuring newly added postings are reached first.
* **Robots Filtering (`isAllowedByRobots`)**:
  - Every candidate URL extracted from sitemaps is strictly evaluated against robots.txt disallow rules before any HTTP request is issued.
  - Rejects `/jobs/1*`, `/jobs/9*`, `/jobs/jobs/`, query parameters `?type=amp`, `?rect=`, `?vendorid=`, `?akamai_redirect=`, etc.
* **Chronological Hydration & Budgeting**:
  - URLs within each sitemap are sorted descending by `lastmod` timestamp (newest first).
  - Enforces per-run budget: default 300 jobs (configurable via `max_jobs` on entry or `ctx.maxJobs` in test/probe mode).
  - Enforces minimum 3,000 ms (3 seconds) delay between individual job page fetches (`MIN_CRAWL_DELAY_MS`).
* **Test Suite & Fixtures**:
  - Test file: [`tests/providers/shine.test.mjs`](file://~/career-agent-seeder/tests/providers/shine.test.mjs) (6 automated tests, covering detection, robots filtering, sitemap index ranking, job sitemap parsing, JSON-LD extraction, crawl delay, and error resiliency).
  - Fixtures: [`tests/fixtures/shine/`](file://~/career-agent-seeder/tests/fixtures/shine/) (`sitemap-index.xml`, `job-sitemap.xml`, `job-detail.html`).
* **Board Entry**:
  - File: [`additions-new-shine.json`](file://~/career-agent-seeder/additions-new-shine.json)

---

## 3. Cutshort (`cutshort`)

### 3.1 robots.txt Analysis
* **URL**: `https://cutshort.io/robots.txt` (HTTP/2 200 OK)
* **Directives**:
  ```text
  User-agent: * 
  Disallow: /profile/ 
  Disallow: /view/j/ 
  Disallow: /view/c/ 
  Disallow: /vj/ 
  Disallow: /vc/ 
  Disallow: /*?job_listing  
  Disallow: /*?ref  
  Disallow: /*hstc  
  Disallow: /*?free_text  
  Disallow: /js/  
  Disallow: /min_js/ 
  Disallow: /apply/ 
  Sitemap: https://cutshort.io/sitemap_index.xml 
  Sitemap: https://cutshort.io/sitemap_jobs.xml 
  ...
  ```
* Disallows several internal job view endpoints (`/view/j/`, `/vj/`, `/*?job_listing`). While `/job/...` pages are included in `sitemap_jobs.xml`, terms of service impose additional restrictions.

### 3.2 Terms of Service Analysis
* **URL**: `https://cutshort.io/terms`
* **Prohibitions**:
  - *"User shall not... Misuse the Services by engagement or facilitation of unlawful, illegal, fraudulent, harmful or unethical conduct... including activities such as attempts to scrape data, cause damage to other users, is strictly illegal and will lead to permanent account suspension without any refunds."*
  - *"You may not use any automated process or service to access and/or use the Service or use any unauthorized means to modify or reroute, or attempt to modify or reroute, the Service."*
  - *"You must not conduct any systematic or automated data collection activities on or in relation to Cutshort."*
  - Unlike Shine, Cutshort's terms do **not** contain any robots.txt safe harbor or scraping exemption for third parties.

### 3.3 Public Syndication Feed Investigation
* **Investigation Target**:
  - Historical reference from Freehire indicated usage of an Amazon S3 XML bucket: `https://cutshort-job-feed-data.s3.ap-southeast-1.amazonaws.com/jobs_data_for_freehire.xml`.
* **Findings**:
  - The S3 object is accessible (`Content-Length: 57,391,277`), but its filename and structure confirm it is a private bespoke partner export: `jobs_data_for_freehire.xml`.
  - All URLs in the feed carry custom tracking tags: `utm_source=freehire-feed`.
  - Cutshort does not maintain or offer any public RSS, Atom, or open syndication XML feed intended for third-party consumption. Programmatic access is gated behind commercial enterprise employer plans ("Find engineering talent via API/MCP").
* **Decision**:
  - **Do Not Implement**. Public crawling violates acceptable use terms, and syndication feeds are private partner integrations. Documented only.
