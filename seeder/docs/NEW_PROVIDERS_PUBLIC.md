# Public Sector & Regional Job Sources Classification & Implementations

Comprehensive audit, classification, and implementation reference for public-sector, national employment service, and regional job board sources comparing against Freehire reference implementations.

## Executive Summary

- **Total Sources Evaluated**: 29
- **Implemented Modules (Class A - Open API / Public Endpoint)**: 6 (`eures`, `jobtech`, `jobnet`, `werkenvoornederland`, `kalibrr`, `mojposao`)
- **Implemented Modules (Class B - Keyed Open Government API)**: 2 (`usajobs`, `francetravail`)
- **Already Existing in Seeder**: 2 (`neogov`, `jobbankca`) — *strictly preserved without edits per hard rules*
- **Excluded / Blocked (Class C - WAF / CAPTCHA / Robots Disallow / Terms Forbid)**: 19

All implemented modules conform to the unified Provider plugin specification, support `max_pages` bounds (honoring `entry.max_pages` and `ctx.maxPages`), maintain strict politeness delays (>= 2.5–3.0 s per request to the same host), enforce `redirect: 'error'`, map real employer names into `company`, and handle empty or malformed envelopes gracefully without uncaught exceptions.

---

## 1. Source Classification Matrix

| Source | Region / Sector | Class | Status | Endpoint / Mechanism | Robots & Terms Status | Auth / Rate Limits | Expected Volume | Full Pull Cost |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **usajobs** | US Federal Govt | (b) | **Implemented** | `https://data.usajobs.gov/api/search` | Open Data API; web spider disallowed, API permitted | `USAJOBS_API_KEY` + `USAJOBS_EMAIL` | ~15,000 jobs | ~150 requests (100/p); ~6.5 min @ 2.5s |
| **eures** | European Union | (a) | **Implemented** | `https://europa.eu/eures/api/jv-searchengine/public/jv-search/search` | Open under Decision 2011/833/EU; Crawl-delay: 10s | Keyless JSON POST; 50/page | ~1.9M jobs (pan-EU); capped per run | ~200 requests (10k jobs); ~10 min @ 3.0s |
| **francetravail** | France (PES) | (b) | **Implemented** | `https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search` | Official partner API; developer portal access | OAuth2 Client Credentials (`FRANCETRAVAIL_CLIENT_ID/SECRET`) | ~350,000 jobs | ~7,000 pages (50/p); chunked by département |
| **jobtech** | Sweden (Arbetsförmedlingen) | (a) | **Implemented** | `https://jobstream.api.jobtechdev.se/stream` | Open Government Data (CC0) | Keyless JSON stream; trailing window | ~40,000 active (~15k in 24h stream) | 1 streaming request (~10-50 MB) |
| **jobnet** | Denmark (STAR) | (a) | **Implemented** | `https://jobnet.dk/bff/FindJob/Search` | Public BFF API; 0 disallows in robots.txt | Keyless GET; requires `x-csrf: 1` header | ~25,000 jobs | ~1,250 requests (20/p); paced 2.5s |
| **werkenvoornederland** | Netherlands (Rijksoverheid) | (a) | **Implemented** | `https://www.werkenvoornederland.nl/sitemap-vacatures.xml` | Robots allows sitemap & listings (only `/login` disallowed) | Keyless XML sitemap | ~1,400 jobs | 1 request for full catalogue sitemap |
| **kalibrr** | Southeast Asia (PH / ID) | (a) | **Implemented** | `https://www.kalibrr.com/kjs/job_board/search` | Robots allows `/kjs/`; terms permit search | Keyless public API; 50/page | ~2,500 tech jobs | ~50 requests; ~2 min @ 2.5s |
| **mojposao** | Balkans (HR / BA) | (a) | **Implemented** | `https://mojposao.hr/api/proxy/jobs/search` | Robots allows API; Crawl-delay: 1s | Keyless JSON proxy; header `x-app: mojposao.hr` | ~3,500 jobs | ~140 requests (25/p); ~6 min @ 2.5s |
| **neogov** | USA (Public/Education ATS) | (d) | **Already Exists** | `https://www.governmentjobs.com/careers/home/index` | Covered by existing `neogov.mjs` | Multi-agency ATS | Agency-specific | Existing module capped at 30 pages |
| **jobbankca** | Canada (Federal ESDC) | (d) | **Already Exists** | `https://www.jobbank.gc.ca/jobsearch/feed/jobSearchRSSfeed` | Covered by existing `jobbankca.mjs` | Keyless Atom feed; Crawl-delay: 5s | ~100k jobs | Existing module capped at 5 pages/keyword |
| **civilservicejobs** | UK (Civil Service) | (c) | **Excluded** | `civilservicejobs.service.gov.uk` | `Disallow: /` across entire domain | Forbidden by robots.txt and Crown Copyright | ~1,500 | N/A (Blocked) |
| **edjoin** | USA (Education) | (c) | **Excluded** | `edjoin.org/Home/LoadJobs` | Terms §5 forbid scraping; API returns HTTP 500 without session | Session/cookie gated | ~15,000 | N/A (Blocked) |
| **jobindex** | Denmark | (c) | **Excluded** | `jobindex.dk/jobsoegning` | Terms §4 strictly forbid automated scraping; active litigation | Legal prohibition | ~30,000 | N/A (Forbidden by terms) |
| **servicepublic** | France (Choisir le SP) | (c) | **Excluded** | `choisirleservicepublic.gouv.fr/nos-offres/` | Unsuitable: 4.5 MB HTML per page (2,200 pages = ~10 GB per pull) | Excessive payload strain | ~54,000 | 2,200 requests x 4.5 MB = 9.9 GB bandwidth |
| **computrabajo** | LATAM | (c) | **Excluded** | `computrabajo.com` | HTTP 403 Forbidden on robots.txt and search | Cloudflare / Imperva WAF | ~100,000 | N/A (Blocked) |
| **catho** | Brazil | (c) | **Excluded** | `catho.com.br` | HTTP 403 Forbidden on robots.txt and endpoints | Akamai Bot Manager / WAF | ~150,000 | N/A (Blocked) |
| **vagas** | Brazil | (c) | **Excluded** | `vagas.com.br` | HTTP 403 Forbidden on robots.txt and endpoints | Imperva Incapsula WAF | ~80,000 | N/A (Blocked) |
| **bumeran** | LATAM (Navent) | (c) | **Excluded** | `bumeran.com.ar/api/` | HTTP 404 / 403 Cloudflare WAF on public edge | Cloudflare WAF | ~50,000 | N/A (Blocked) |
| **infojobs** | Spain / Italy (Adevinta) | (c) | **Excluded** | `infojobs.net` | Robots disallows offer views; Terms forbid unauthorized scraping | Commercial license only | ~40,000 | N/A (Forbidden by terms & robots) |
| **bayt** | Middle East | (c) | **Excluded** | `bayt.com` | `Disallow: /` in robots.txt; HTTP 403 Cloudflare Challenge | Cloudflare anti-bot | ~60,000 | N/A (Blocked) |
| **wuzzuf** | Egypt / Middle East | (c) | **Excluded** | `wuzzuf.net` | HTTP 403 Cloudflare Challenge ("Just a moment") | Cloudflare anti-bot | ~15,000 | N/A (Blocked) |
| **gulftalent** | Middle East | (c) | **Excluded** | `gulftalent.com` | `Disallow: /` in robots.txt; HTTP 403 Cloudflare Challenge | Cloudflare anti-bot | ~10,000 | N/A (Blocked) |
| **seek** | Australia / NZ / APAC | (c) | **Excluded** | `seek.com.au/api/jobsearch/` | Robots explicitly specifies `Disallow: /api/jobsearch/` and `Disallow: */job/` | Strict terms §4.1(e) prohibition | ~150,000 | N/A (Forbidden by robots & terms) |
| **mynavi** | Japan | (c) | **Excluded** | `tenshoku.mynavi.jp` | HTTP 403 Forbidden on search endpoint; Crawl-delay: 30s | Strict anti-bot protection | ~20,000 | N/A (Blocked) |
| **pracuj** | Poland | (c) | **Excluded** | `pracuj.pl` | HTTP 403 Cloudflare Challenge ("Just a moment") | Cloudflare anti-bot | ~50,000 | N/A (Blocked) |
| **jobs.ch (jobsch)** | Switzerland | (c) | **Excluded** | `jobs.ch` | Robots explicitly specifies `Disallow: /api/` and `Disallow: /api_proxy/` | Terms forbid scraping | ~60,000 | N/A (Forbidden by robots) |
| **infostud** | Serbia | (c) | **Excluded** | `poslovi.infostud.com` | Robots explicitly specifies `Disallow: /search/*` | Terms prohibit scraping | ~5,000 | N/A (Forbidden by robots) |
| **hzz** | Croatia (PES) | (c) | **Excluded** | `burzarada.hzz.hr` | Vacancy detail print page enforces cookie session (302 redirect loop) | Session-cookie gateway | ~7,500 | N/A (Session-gated) |
| **gupy** | Brazil (ATS) | (c) | **Excluded** | `private-api.gupy.io` | `gupy.io/robots.txt` returned HTTP 403; private API | Private internal API | Variable | N/A (Not an open regional board) |

---

## 2. Details of Implemented Modules

### 2.1 USAJOBS (`sources/providers/usajobs.mjs`)
- **Category**: Class (b) — Keyed Open Government API
- **Endpoint**: `https://data.usajobs.gov/api/search`
- **Authentication**: Free API key via [USAJOBS Developer Portal](https://developer.usajobs.gov/). The module reads `USAJOBS_API_KEY` and `USAJOBS_EMAIL` from `process.env`. If absent, gracefully skips live network requests with an informative console log.
- **Normalization**: Extracts `OrganizationName` or `DepartmentName` as the `company`, cleans explicit `:443/` port artifact from `PositionURI`, maps `PositionLocation`, and formats start date into `postedAt`.
- **Throttling & Caps**: Default cap of 5 pages (100 jobs/page = 500 jobs); hard ceiling of 50 pages; 2,500 ms inter-request delay.

### 2.2 EURES (`sources/providers/eures.mjs`)
- **Category**: Class (a) — Public Pan-European Open Data API
- **Endpoint**: `https://europa.eu/eures/api/jv-searchengine/public/jv-search/search`
- **Authentication**: Keyless public POST endpoint. Official European Commission open mobility database.
- **Normalization**: Selects preferred language title/description from `translations`, formats country codes from `locationMap`, maps `employer.name` into `company`, constructs canonical portal URL `https://europa.eu/eures/portal/jv-se/jv-details/{id}?lang=en`.
- **Throttling & Caps**: Default cap of 5 pages (50 jobs/page = 250 jobs); hard ceiling of 20 pages; 3,000 ms inter-request delay respecting EURES crawl courtesy guidelines.

### 2.3 France Travail (`sources/providers/francetravail.mjs`)
- **Category**: Class (b) — Keyed Open Government Partner API
- **Endpoint**: OAuth2 at `https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire`, Search at `https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search`
- **Authentication**: Free OAuth2 client credentials via [francetravail.io](https://francetravail.io/). Reads `FRANCETRAVAIL_CLIENT_ID` and `FRANCETRAVAIL_CLIENT_SECRET`. If absent, safely skips without throwing.
- **Normalization**: Maps `intitule` -> title, `entreprise.nom` -> company, `lieuTravail.libelle` -> location, `origineOffre.urlOrigine` -> url, `dateCreation` -> postedAt.
- **Throttling & Caps**: Default cap of 5 pages (50 jobs/page = 250 jobs); hard ceiling of 25 pages; 2,500 ms delay.

### 2.4 JobTech Sweden (`sources/providers/jobtech.mjs`)
- **Category**: Class (a) — Open Government Data Streaming API
- **Endpoint**: `https://jobstream.api.jobtechdev.se/stream?date={ISO_DATE}`
- **Authentication**: Keyless open government data under CC0.
- **Normalization**: Filters out `removed: true` events, maps `headline` -> title, `employer.workplace` / `employer.name` -> company, municipality/region -> location, `webpage_url` or Platsbanken link -> url, `publication_date` -> postedAt.
- **Throttling & Caps**: Rolling 24-hour change window; caps items at 500 default (up to 5,000 max); 2,500 ms pacing.

### 2.5 Jobnet Denmark (`sources/providers/jobnet.mjs`)
- **Category**: Class (a) — Open Public Employment Service BFF API
- **Endpoint**: `https://jobnet.dk/bff/FindJob/Search?PageNumber={p}&ResultsPerPage=20&OrderType=PublicationDate`
- **Authentication**: Keyless; requires header `x-csrf: "1"` and standard query parameters.
- **Normalization**: Maps `title` -> title, `hiringOrgName` -> company, `postalDistrictName` + country -> location, external `jobAdUrl` or canonical detail link -> url, `publicationDate` -> postedAt.
- **Throttling & Caps**: Default cap of 5 pages (20 jobs/page = 100 jobs); hard ceiling of 25 pages; 2,500 ms delay.

### 2.6 Werken voor Nederland (`sources/providers/werkenvoornederland.mjs`)
- **Category**: Class (a) — Open Central Government Vacancy Sitemap
- **Endpoint**: `https://www.werkenvoornederland.nl/sitemap-vacatures.xml`
- **Authentication**: Keyless XML sitemap.
- **Normalization**: Parses standard pattern `/vacatures/<slug>-<agency>-<year>-<id>`, un-slugifies title, assigns employing ministry/agency acronym (e.g., `RWS`, `DEF`, `FIN`) as company.
- **Throttling & Caps**: 1 single sitemap request covers entire active catalogue (~1,400 vacancies); capped at 300 default (up to 1,500 max).

### 2.7 Kalibrr (`sources/providers/kalibrr.mjs`)
- **Category**: Class (a) — Regional Southeast Asia Public Search API
- **Endpoint**: `https://www.kalibrr.com/kjs/job_board/search?limit=50&offset={offset}&job_function=IT%20and%20Software`
- **Authentication**: Keyless public API used by frontend.
- **Normalization**: Maps `name` -> title, `company_info.name` -> company, city/country components -> location, direct apply link (filtering opaque shorteners) or canonical posting URL -> url, `activated_at` -> postedAt.
- **Throttling & Caps**: Default cap of 5 pages (50 jobs/page = 250 jobs); hard ceiling of 25 pages; 2,500 ms delay.

### 2.8 MojPosao (`sources/providers/mojposao.mjs`)
- **Category**: Class (a) — Regional Balkans Public Search API
- **Endpoint**: `https://mojposao.hr/api/proxy/jobs/search?page={p}`
- **Authentication**: Keyless; routes market via `x-app: mojposao.hr` header.
- **Normalization**: Iterates nested job rows inside `items[].jobs[]`, maps `title` -> title, `organization.name` -> company, `location` -> location, canonical detail slug -> url, `publishedAt` -> postedAt.
- **Throttling & Caps**: Default cap of 5 pages (25 items/page ~ 50-75 postings); hard ceiling of 25 pages; 2,500 ms delay.

---

## 3. Detailed Reasons for Exclusions (Class C)

1. **SEEK (`seek.com.au`)**:
   - Robots.txt explicitly disallows `/api/jobsearch/` and `*/job/`.
   - Terms of Use § 4.1(e) strictly prohibit scraping or automated harvesting.
   - Classification: Excluded (Violates robots.txt & terms).

2. **Civil Service Jobs UK (`civilservicejobs.service.gov.uk`)**:
   - Robots.txt contains `User-agent: * Disallow: /`.
   - Classification: Excluded (Site-wide robots disallow).

3. **Jobindex (`jobindex.dk`)**:
   - Terms § 4 strictly prohibit scraping and data reuse without commercial contract.
   - Danish Supreme Court established precedents protecting Jobindex database rights against scrapers.
   - Classification: Excluded (Legal / Terms prohibition).

4. **Choisir le service public (`choisirleservicepublic.gouv.fr`)**:
   - Tested live payload size is **4.53 MB per HTML page** due to inline filter trees.
   - Pulling 2,200 pages would consume ~10 GB bandwidth per crawl, creating denial-of-service pressure on civil service servers.
   - Classification: Excluded (Prohibitive network cost / anti-politeness risk).

5. **Cloudflare & WAF Blocked Regional Boards**:
   - `computrabajo` (LATAM): HTTP 403 Forbidden.
   - `catho` (Brazil): HTTP 403 Forbidden.
   - `vagas` (Brazil): HTTP 403 Forbidden.
   - `bumeran` (LATAM): HTTP 404 / 403 Cloudflare WAF.
   - `bayt` (Middle East): Cloudflare Challenge 403 + `Disallow: /`.
   - `wuzzuf` (Egypt): Cloudflare Challenge 403.
   - `gulftalent` (Middle East): Cloudflare Challenge 403 + `Disallow: /`.
   - `pracuj` (Poland): Cloudflare Challenge 403.
   - `mynavi` (Japan): HTTP 403 Forbidden.
   - Classification: Excluded (Protected by anti-bot WAFs; bypassing prohibited under hard rules).

6. **Robots & Terms Disallowed Regional Boards**:
   - `infojobs` (Spain): Robots.txt disallows `/ver-oferta.xhtml` and `/visualizar_oferta.*`.
   - `jobs.ch` (Switzerland): Robots.txt disallows `/api/` and `/api_proxy/`.
   - `infostud` (Serbia): Robots.txt disallows `/search/*`.
   - Classification: Excluded (Robots disallow / Terms forbid).

7. **Session / Cookie Gated**:
   - `edjoin` (USA): Direct HTTP returns 500 error; requires session context.
   - `hzz` (Croatia): Detail pages require session cookies (returns 302 loop on unauthenticated GET).
   - Classification: Excluded (Requires browser session state).

## Merge status (2026-11-14)
Merged into `providers.json`: eures, jobtech, jobnet, werkenvoornederland, kalibrr, mojposao (keyless, small default caps; raise `max_pages` per entry once the first pulls look healthy).
NOT merged yet: usajobs (needs `USAJOBS_API_KEY` + `USAJOBS_EMAIL`) and francetravail (needs `FRANCETRAVAIL_CLIENT_ID/SECRET`): without the keys every run would count them as failing boards. Entries stay in `additions-new-public.json`; add them to `providers.json` after setting the keys in the seeder env.
