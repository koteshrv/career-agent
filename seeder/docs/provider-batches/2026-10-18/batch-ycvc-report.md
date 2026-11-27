# batch-ycvc: YC jobs, Indian VC portfolio boards, missing startup ATS

Date: 2026-10-18. All probing was sequential with at least 1.5 s between requests, used no login, and used no stealth or proxies. No Workable board was touched.

## (A) Y Combinator: skipped, because the terms forbid it

- `ycombinator.com/robots.txt` allows `/jobs` and `/companies/<slug>/jobs`. It disallows only `/companies?*`, `/library?*` and `/verify/*`.
- The YC Terms of Use (https://www.ycombinator.com/legal) forbid it outright:
  > "you agree not to modify, copy, frame, **scrape** ... the Site or the Site Content" and "you will not engage in or use any **data mining, robots, scraping or similar data gathering or extraction methods**."
- Work at a Startup (`workatastartup.com`) is YC's own site. Its robots.txt allows everything, but `/terms` answered 406 to a non-browser client, and applying needs a YC account. The ycombinator.com terms above cover the Site.
- Decision: no `ycombinator` provider. I made no further automated requests to ycombinator.com, which includes the `/companies/location/india` directory.
- What covers it instead: YC companies mostly hire through their own Ashby, Greenhouse or Lever boards. The parallel India-YC agent is adding those boards per company, so no YC feed is needed for deduping.

## (B) VC portfolio boards

These boards aggregate many companies. `Job.url` is the portfolio company's own ATS link, so a job at a company we already crawl directly collapses on URL dedup downstream. The name check below shows how much the company sets overlap.

### Added (`batch-ycvc-entries.json`, each checked with one `node sources/bridge.mjs` run)

| Entry | Platform | Live result | India-located | Companies already crawled directly |
|---|---|---|---|---|
| Peak XV (portfolio), `careers.peakxv.com` | consider `sequoia-capital-india` | 2,401 jobs at size 3000 (a size-1500 run was truncated) | about 50% | 35 of 108 (Meesho, Groww, CRED, Freshworks, Practo...) |
| Surge by Peak XV (portfolio), `careers.surge.peakxv.com` | consider `surge-ahead` | 740 | 56% | 6 of 44 |
| Chiratae Ventures (portfolio), `careers.chiratae.com` | consider `chiratae` | 562 | 73% | 5 of 28 |
| Omnivore (portfolio), `jobs.omnivore.vc` | getro 4284 | 100 | 79% | n/a (agritech, 8 companies) |
| Antler (portfolio), `careers.antler.co` | getro 7715 | 800 (the default 40-page cap) | about 10% (76 jobs) | global; included for Antler India |
| TrueFoundry (Peak XV/Surge portfolio, found via the boards) | greenhouse `truefoundry` | 23 own jobs | 13 | n/a |

Naming follows the existing pattern `"<Fund> (portfolio)"` with `domain: startup`. Every entry was deduped by normalized name against `providers.json` and every parallel batch's `batch-*-entries.json` and sibling `providers.json`, and also by URL and by consider board id. None collided.

### Already in providers.json

Accel (getro, `jobs.accel.com`; covers Accel India), Lightspeed (consider `lightspeed`; covers Lightspeed India), Bessemer (consider `bessemer-ventures`; covers Bessemer India), 3one4 Capital (getro).

### Checked, no usable board

- **Elevation Capital:** `talent.elevationcapital.com` is a custom app. Its public JSON (`/api/v1/public/jobs`) listed only 1 job, so it isn't worth a provider. Revisit if it grows.
- **Blume:** `jobs.blume.vc` resolves but returns 404 on `/` and `/jobs`.
- **Nexus Venture Partners:** no board. `nexus.getro.com` is a trap: it is Nexus (nexus.gg, a gaming company), not Nexus VP, and its search API 404s.
- **No board found** (homepage links, `jobs.`/`careers.`/`talent.`/`portfoliojobs.` subdomains and `<slug>.getro.com` all checked): Z47 (Matrix India), Kalaari, Stellaris, Prime Venture, Info Edge Ventures, Fireside, 100X.VC, Together Fund, India Quotient, WEH, YourNest, Speciale Invest.
- **Chiratae, the firm's own jobs:** `chiratae.zohorecruit.com`. These are the VC firm's own roles, so I left them out.
- **B Capital** (getro 515, `jobs.b.capital`): live, but only 8% India and dominated by "Remote" (the company). Not added.

## (C) Missing startup ATS platforms: tally and decision

### Direct sample: careers pages of 91 Indian startups

The sample mixes YC-backed (Razorpay, Meesho, Groww, Zepto, Clear, FamPay, Vahan, Mudrex, Fyle, Bolna, Dodo Payments, SigNoz, SuperTokens, Middleware, Requestly, Keploy...) and other well-known startups. I fetched each company's own `/careers` page, falling back to the homepage, and took the first ATS link found. 28 JS-rendered pages also had their first-party JS bundles scanned, which found only a CMS (Strapi, Sanity) and one MyNextHire link.

| Primary careers host | Companies |
|---|---|
| Self-hosted / JS-rendered page with no ATS link | 40 |
| darwinbox | 9 |
| keka | 6 |
| blocked / unreachable (403, 202 WAF, DNS) | 6 |
| ashby | 5 |
| greenhouse | 3 |
| kula | 3 |
| pyjamahr, lever, freshteam, turbohire | 2 each |
| Google Forms / Typeform only | 2 |
| manatal, workday, workable, jazzhr, mynexthire, trakstar, gem | 1 each |
| wellfound | 1 (ToolJet) |
| notion | 1 (Chatwoot) |

### Portfolio sample: apply-URL hosts of 193 companies on the Peak XV, Surge, Chiratae and 3one4 boards

Counted as distinct companies per host family:

linkedin 17 · keka 15 · **instahyre 14** · **cutshort 11** · darwinbox 10 · zohorecruit 8 · smartrecruiters 8 · lever 8 · kula 7 · freshteam 7 · ashby 7 · greenhouse 6 · workable 5 · trakstar 5 · turbohire 3 · pyjamahr 3 · indeed 3 · workday 2 · wellfound 2 · careerpuck 2 · mynexthire 2 · manatal 2 · google-forms 2 · teamtailor, rippling, recruiterflow, sensehq 1 each · about 40 one-off company or own-domain hosts.

Platforms from the brief that appeared **zero** times in both samples: Homerun, Polymer, Hirect, Hirehive, Hireology, ApplicantPro, JobScore, Jobvite, BambooHR, Pinpoint, Breezy. Notion appeared once.

### Decision: no new ATS module this batch

The hosts we don't support that do show up all fail a rule rather than lacking a module:

- **LinkedIn** (17): its ToS forbids scraping, and the extension path covers it.
- **Instahyre** (14) and **Cutshort** (11): candidate marketplaces, not employer ATSs. Recruiters often post the listings (for example "Posted by ... Talent Architect at Grizmo Labs"), and "Apply" needs a candidate account. That fails the Source Indexing Policy ("read and apply to without paying or registering").
- **Wellfound** (3): needs registration to apply and sits behind a bot wall.
- **Indeed** (3): ToS, and the extension path covers it.
- **careerpuck** (2): a career-page skin over Greenhouse. The one India tenant, TrueFoundry, was added as a plain greenhouse entry.
- **Notion** (1): free-form pages, and the only data path is Notion's internal `loadPageChunk` API.

No candidate that is policy-eligible and has public JSON or HTML reached 2 tenants, so I wrote no module (YAGNI). The real gap is the about 44% of startups that run self-hosted or JS-rendered careers pages, which no ATS module can reach. That points to the browser/sniff path (`sniff.mjs`, `transport: browser`), not a new provider.

Freshteam is still live on 9 sampled companies (Haptik, Zolve, Ninjacart...), so watch for the shutdown migrations.

## Not done

- No `providers.json` edits; entries are in `batch-ycvc-entries.json`.
- Capillary Technologies (`capillarytech.sensehq.com`) shows up on Peak XV, but the tenant's `/careers` now 404s. Not added.
- Clear (ClearTax, YC) is on `clear.darwinbox.in`. I left it to the YC-India agent; it is not in providers.json yet.
