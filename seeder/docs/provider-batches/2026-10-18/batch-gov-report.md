# Indian government / PSU providers: batch report (2026-10-18)

Entries are in `batch-gov-entries.json` (providers.json shape). `providers.json` is unchanged.
Every entry was checked with one live `node sources/bridge.mjs '<entry>'` run. All requests
were sequential with at least 2 s between them, used the default `career-agent/1.0` User-Agent,
and went through no proxy, stealth plugin or captcha solving.

## Modules built

| Provider | Source | Requests per run | Live: tech / all open | Notes |
|---|---|---|---|---|
| `isro` | `www.isro.gov.in/ViewAllOpportunities.html` (all centres) + `Careers.html` (deadline extensions) | 2 | **1 / 4** | Static table. Closed adverts (most of the table) are dropped. The extension notice moved IPRC/RMT/2026/01 from 05 Oct to 24 Oct. |
| `sbi` | `sbi.bank.in/web/careers/current-openings` + `recruitment.sbi.bank.in/<advt>/apply` per open advert | 1 + open adverts (3 today) | **6 / 14** | One row per post, e.g. "AI Solution Architect (Advt. No. CRPD/SCO/2026-27/30)". The URL is the advert PDF plus `&post=<id>`, so each post gets its own dedup key. The server ignores the extra parameter (checked: 206 application/pdf). |
| `hal` | `hal-india.co.in/backend/wp-json/hal/v1/career` + `career_detail` (JSON) | 1 + wanted notices | **0 / 3** | Results and shortlist notices are dropped. Detail calls are made only for notices that pass the filter, to get the PDF URL, because the site's detail route has no id in the URL. Today nothing is tech. |
| `cdac` | `www.cdac.in/index.aspx?id=current_jobs` | 1 | **7 / 8** | Hand-edited page. It reads the Current Openings and Rolling Advertisements sections and skips select lists, notices and commented-out items. The tech filter also reads the sub-link text, e.g. "(Project Manager, Senior Project Engineer, ...)". |

Shared logic is in `sources/providers/_india-gov.mjs`. It has the tech-post regex, Indian date
parsing (`09-11-2026`, `24.10.2026`, `07-Oct-2026`, `Sept 15,2026`), the open rule, the
not-an-opening regex and a city lookup. The leading `_` keeps the registry from loading it as a provider.

Row shape: `title` (post + advert number where the source has one), `url`, `company`,
`location` (centre or division city, else `India`), `postedAt`, `closingAt` (an extra
epoch-ms field that the runner ignores; the last date is also written into `description`),
and `description` (a summary built from the list text).

### Tech filter, and `all_posts`

Without any flag, each module keeps only posts matching Scientist/Engineer, IT/systems,
software, computer, cyber, data/analytics, AI/ML, electronics/electrical, telecom/network,
architect, technical, research fellow/associate, project engineer/associate/manager/staff.
Set `"all_posts": true` on the entry to get every open post. Each run logs
`<id>: N tech-relevant of M open posts` to stderr, which the bridge forwards.
Results and shortlists are never returned, even with `all_posts`.

### Robots / terms

- ISRO: robots.txt returns 404, so nothing is disallowed.
- SBI: `Disallow:` (empty), so everything is allowed. recruitment.sbi.bank.in has no robots.txt (503 page).
- HAL: robots.txt disallows only `/cgi-bin/`.
- C-DAC: `Allow: /`.

## Skipped

| Source | Why |
|---|---|
| **Unstop** | The Terms of Use (`/legal/terms-of-use`) have no clause against automated access or reuse, and robots.txt allows `/api/public/*`, so the module was built against the public search API (`/api/public/opportunity/search-result`, 686 open jobs). Both live bridge runs got **HTTP 403**. curl reaches the same URL (200), so the WAF is fingerprinting Node's client, and after a few probes it briefly blocked curl too. Getting through would mean impersonating a browser or another client (the repo's `transport: browser` uses the stealth plugin), which is ruled out. The module, test and fixture were removed rather than shipped flaky. Also note that applying on Unstop needs an account, which conflicts with the "apply without registering" line of the Source Indexing Policy. |
| ECIL | robots.txt has `User-agent: *` / `Disallow: /`. |
| RBI | Captcha. Skipped as instructed, no attempt made. |
| DRDO / CEPTAM | Every path, robots.txt included, returns the NIC "URL is inaccessible at this time" 404, which is the same NIC bot-check front as recruitment.nic.in. |
| NIC (recruitment.nic.in) | "Website is under Maintenance" page behind a FingerprintJS bot-cookie script. |
| BHEL (careers.bhel.in) | The index serves an obfuscated `eval(function(p,a,c,k,e,d)…)` JS challenge. Getting past it would mean executing the challenge. |
| BEL (bel-india.in) | TLS fails: "unable to get local issuer certificate", because the server sends an incomplete chain. Fixing it would mean turning off certificate verification. |
| IBPS (ibps.in) | TLS handshake fails ("unexpected message") from this host. |
| NCS (ncs.gov.in) | Angular SPA. The `/job-listing` route sits behind a route guard on an undocumented `api.ncs.gov.in` backend, so there is no plain public endpoint. NCS is also a multi-employer aggregator whose government listings are re-posts of other sites, which conflicts with rule 5 (one source per provider). |

## Caveats

- Counts are small and depend on the day. ISRO opens Scientist/Engineer adverts a few times a
  year, and HAL's list is mostly results right now. The modules report honest zeros rather
  than treating closed adverts as live.
- An ISRO advert with no last date counts as open for 60 days after it opened
  (`NO_DEADLINE_WINDOW_MS`).
- C-DAC shows no closing dates, so presence on the "Current Openings" page is treated as open.
