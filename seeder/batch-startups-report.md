# India startup batch: report

Candidates: **363** (172 YC companies headquartered in India from ycombinator.com/companies/location/india, plus 191 curated funded Indian startups/scaleups not on the YC list).

| outcome | count |
|---|---|
| verified, added | 36 |
| no public board (supported ATS) | 287 |
| blocked | 16 |
| duplicate | 24 |

Added: 36 entries (9 YC, 27 curated), 453 live jobs, 353 of them in India. ATS mix: keka 11, ashby 8, zohorecruit 8, dover 3, lever 2, zwayam 1, recruiterflow 1, greenhouse 1, rippling 1.

## Method

1. For each candidate, fetched the homepage and its careers links (plain HTTP, 1.1 s between requests per worker) and matched ATS hosts in the HTML.
2. Pages with no ATS link were rendered in plain headless Chromium (no stealth plugin). Links, iframes and network requests were captured, and careers links one level down were rendered too.
3. Kept only a board the company's own site links to. No slug guessing, on any ATS.
4. Ran one live `node sources/bridge.mjs` per board. An entry is added only if it returned jobs that match the company. India count = location/title contains "India" or an Indian city or state name (never bare "IN").
5. Checked each added entry for duplicates against providers.json by normalized name, by fuzzy substring and by board URL. Also checked against the in-flight gcc/gov/listed batch files.

## Notes

- **keka.mjs fix (same branch):** newer Keka careers pages have no org GUID in the HTML (inito, wingify, scrut, exponentenergy, adda247). The provider threw "no organisation id found". It now falls back to the tenant feed `/careers/api/jobs/default/active`, which returns the same job array. Five added entries depend on it. The test is updated (`node --test tests/providers/keka.test.mjs`). career-agent carries a copy of `sources/providers`, so sync the change there.
- **Darwinbox:** 5 company-linked tenants (Clear, InsuranceDekho, FarEye, Kale Logistics, Josh Talks). Cloudflare 403s plain HTTP, and the repo's `transport: "browser"` loads puppeteer-extra-plugin-stealth, so they were recorded as blocked and not verified. They can be added later with `transport: "browser"` if that transport is acceptable.
- **Workable:** 5 company-linked boards skipped as instructed (Writesonic, Weekday, Lokal, BharatX, DeHaat).
- **Traps rejected:** Ola Electric links the existing "Ola" TurboHire org. Setu embeds Pine Labs' TurboHire org. Dyte (now Cloudflare), Requestly (now BrowserStack) and LotusPay (now Juspay) link their acquirers' tracked boards. Kapture CX = existing "Kapture CRM". Chaos Genius links Flexera's Workday. The existing "Cradle" entry is Cradle bio (Zurich), not the YC fintech.
- **No public board:** most YC India companies are 2-20 people and hire through YC's job page, Wellfound, LinkedIn, email or forms. Several large curated names run their own careers site or an ATS with no provider: Zappyhire (Credgenics), Skillate (Pristyn Care), Flexiele (Moglix), Recruiterbox (Drip Capital), own ATS (Dezerv, Gnani.ai). Six linked boards were empty or unreadable (AccioJob, Mintifi, Captain Fresh, Ultrahuman, Infra.Market and Pepper Content returned 0 jobs; GroMo is a legacy Zoho iframe portal; Mudrex's Manatal org 404s).
- **Freshteam:** no board added (Pepper Content's was empty).

## Companies

| company | source | ATS | added? | jobs | India jobs | notes |
|---|---|---|---|---|---|---|
| 100ms | curated | lever | yes | 8 | 8 |  |
| Adda247 | curated | keka | yes | 15 | 15 | new Keka layout without org id: needs the keka.mjs feed fallback in this branch |
| Bolna AI | YC F2025 | ashby | yes | 7 | 7 |  |
| Cardboard | YC W2026 | ashby | yes | 7 | 7 |  |
| Clueso | YC W2023 | ashby | yes | 3 | 2 |  |
| Codingal | YC W2021 | dover | yes | 11 | 11 |  |
| Composio | curated | ashby | yes | 30 | 3 | Bengaluru + SF; most roles SF |
| Dozee | curated | lever | yes | 20 | 17 |  |
| Exponent Energy | curated | keka | yes | 1 | 1 | new Keka layout without org id: needs the keka.mjs feed fallback in this branch |
| Fyers | curated | zohorecruit | yes | 6 | 6 |  |
| Glance | curated | greenhouse | yes | 35 | 19 | InMobi group; separate Greenhouse board from InMobi |
| GoKwik | curated | keka | yes | 25 | 25 |  |
| Inito | YC W2019 | keka | yes | 15 | 11 | new Keka layout without org id: needs the keka.mjs feed fallback in this branch |
| Instamojo | curated | recruiterflow | yes | 5 | 5 |  |
| Kore.ai | curated | rippling | yes | 10 | 6 | US HQ (Orlando) with a large Hyderabad hub; this is its India-specific Rippling board |
| Loop Health | YC W2020 | keka | yes | 17 | 15 |  |
| Pazcare | curated | zohorecruit | yes | 1 | 1 |  |
| Plane | curated | ashby | yes | 33 | 10 |  |
| Recur Club | curated | keka | yes | 16 | 16 | site links founderlink.keka.com (FounderLink Technologies, Recur Club parent) |
| SalaryBox | YC S2021 | zohorecruit | yes | 2 | 2 |  |
| SALT | YC W2022 | dover | yes | 2 | 2 |  |
| Scrut Automation | curated | keka | yes | 8 | 8 | new Keka layout without org id: needs the keka.mjs feed fallback in this branch |
| SigNoz | curated | ashby | yes | 15 | 14 |  |
| Skit.ai | curated | keka | yes | 12 | 12 |  |
| Smallest.ai | curated | ashby | yes | 2 | 2 |  |
| Snapmint | curated | zwayam | yes | 35 | 35 | zwayam tenant careers.snapmint.com (companyId captured from the page request) |
| Spendflo | curated | zohorecruit | yes | 4 | 1 | Chennai + SF; most roles US |
| SpotDraft | curated | ashby | yes | 14 | 10 |  |
| Springworks | curated | zohorecruit | yes | 5 | 5 | site links billedright.zohorecruit.in (Springworks legal entity) |
| STAGE | curated | zohorecruit | yes | 11 | 11 |  |
| Testsigma | curated | keka | yes | 3 | 2 |  |
| Toddle | curated | keka | yes | 18 | 15 |  |
| Tricog | curated | zohorecruit | yes | 4 | 4 |  |
| Volopay | YC S2020 | dover | yes | 8 | 7 |  |
| VWO (Wingify) | curated | keka | yes | 21 | 17 | new Keka layout without org id: needs the keka.mjs feed fallback in this branch |
| Wadhwani AI | curated | zohorecruit | yes | 24 | 21 |  |
| Ather Energy | curated | - | duplicate |  |  | already tracked as Ather Energy (darwinbox) |
| Cashfree Payments | YC S2017 | - | duplicate |  |  | already tracked as Cashfree Payments (kula) |
| Dyte | YC W2021 | greenhouse | duplicate |  |  | acquired by Cloudflare; careers link goes to the Cloudflare Greenhouse board (tracked) |
| Exotel | curated | - | duplicate |  |  | already tracked as Exotel (trakstar) |
| Groww | YC W2018 | - | duplicate |  |  | already tracked as Groww (greenhouse) |
| Hasura | curated | - | duplicate |  |  | already tracked as Hasura (gem) |
| Innovaccer | curated | - | duplicate |  |  | already tracked as Innovaccer (workable) |
| Kapture CX | curated | keka | duplicate |  |  | kapturecrm.keka.com already tracked as "Kapture CRM" |
| Khatabook | YC S2018 | - | duplicate |  |  | already tracked as Khatabook (turbohire) |
| Kodo | YC W2021 | - | duplicate |  |  | already tracked as Kodo (pyjamahr) |
| Lenskart | curated | - | duplicate |  |  | already tracked as Lenskart (ainterviews) |
| Licious | curated | - | duplicate |  |  | already tracked as Licious (mynexthire) |
| LotusPay | YC S2017 | - | duplicate |  |  | careers link goes to juspay.io/careers (Juspay tracked) |
| Meesho | YC S2016 | - | duplicate |  |  | already tracked as Meesho (lever) |
| Ninjacart | curated | - | duplicate |  |  | already tracked as Ninjacart (darwinbox) |
| Ola Electric | curated | turbohire | duplicate |  |  | careers link is the olacareers TurboHire org already tracked as "Ola" |
| Orange Health Labs | YC S2020 | - | duplicate |  |  | already tracked as Orange Health (darwinbox) |
| Perfios | curated | - | duplicate |  |  | already tracked as Perfios (darwinbox) |
| Razorpay | YC W2015 | - | duplicate |  |  | already tracked as Razorpay (greenhouse) |
| Requestly | curated | workday | duplicate |  |  | acquired by BrowserStack; careers link goes to the BrowserStack Workday board (tracked) |
| Rocketlane | curated | - | duplicate |  |  | already tracked as Rocketlane (kula) |
| Setu | curated | turbohire | duplicate |  |  | careers link embeds the Pine Labs TurboHire org (Pine Labs tracked) |
| Sprinto | curated | - | duplicate |  |  | already tracked as Sprinto (lever) |
| Zepto | YC W2021 | - | duplicate |  |  | already tracked as Zepto (darwinbox) |
| BharatX | YC W2022 | workable | blocked |  |  | apply.workable.com/bharatx linked; Workable skipped (rate-limiting us) |
| Blinkit | curated | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (403); no link to verify |
| Capillary Technologies | curated | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (403); no link to verify |
| Clear | YC S2014 | darwinbox | blocked |  |  | clear.darwinbox.in linked; Darwinbox Cloudflare 403s plain HTTP, browser transport (stealth plugin) not used |
| DeHaat | curated | workable | blocked |  |  | apply.workable.com/agrevolution linked; Workable skipped (rate-limiting us) |
| FarEye | curated | darwinbox | blocked |  |  | fareye.darwinbox.in linked; Darwinbox Cloudflare 403s plain HTTP, browser transport (stealth plugin) not used |
| INDmoney | curated | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (403); no link to verify |
| InsuranceDekho | curated | darwinbox | blocked |  |  | insurancedekho.darwinbox.in linked; Darwinbox Cloudflare 403s plain HTTP, browser transport (stealth plugin) not used |
| Josh Talks | curated | darwinbox | blocked |  |  | joshtalkshrms.darwinbox.in linked; Darwinbox Cloudflare 403s plain HTTP, browser transport (stealth plugin) not used |
| Kale Logistics | curated | darwinbox | blocked |  |  | kale.darwinbox.in linked; Darwinbox Cloudflare 403s plain HTTP, browser transport (stealth plugin) not used |
| Lokal | YC S2019 | workable | blocked |  |  | apply.workable.com/lokal-app linked; Workable skipped (rate-limiting us) |
| Nykaa | curated | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (None); no link to verify |
| PayCrunch | YC W2022 | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (403); no link to verify |
| Playment | YC W2017 | - | blocked |  |  | site answered 403 to a plain request and the rendered page did not load (403); no link to verify |
| Weekday | YC W2021 | workable | blocked |  |  | apply.workable.com/weekday-1 linked; Workable skipped (rate-limiting us) |
| Writesonic | YC S2021 | workable | blocked |  |  | apply.workable.com/writesonic linked; Workable skipped (rate-limiting us) |
| 100x | YC S2022 | - | no |  |  | email applications only |
| 5C Network | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Able | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| AccioJob | YC W2019 | keka | no | 0 | 0 | acciojob.keka.com linked; board live but 0 open jobs |
| Advantage Club | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Airmeet | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| AlgoSurg Inc | YC W2018 | - | no |  |  | no ATS link on careers page (static + rendered) |
| AlgoTest | YC S2022 | - | no |  |  | YC Work at a Startup only |
| AlgoUniversity | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Apna | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Apollo | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Appsmith | curated | - | no |  |  | Google Form |
| AppX | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Arya.ag | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Arya.ai | curated | - | no |  |  | Wellfound only |
| Atomicwork | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Avaamo | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Battery Smart | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bellatrix Aerospace | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| BentoLabs AI | YC P2026 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Better Opinions | YC W2022 | - | no |  |  | site unreachable |
| Betterhalf | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bewakoof | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bikry | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bimaplan | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Binks | YC S2019 | - | no |  |  | Google Form |
| Bizongo | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| BlackBuck | curated | - | no |  |  | no ATS link on rendered careers page |
| Blitzllama | YC W2022 | - | no |  |  | no careers page found |
| boAt | curated | - | no |  |  | LinkedIn only |
| Bounce | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bueno Finance | YC W2021 | - | no |  |  | site unreachable |
| Bulk MRO Industrial Supply | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Bureau | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| BusinessOnBot | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Captain Fresh | curated | zohorecruit | no | 0 | 0 | captainfresh.zohorecruit.com linked; 0 open jobs |
| CashBook | YC W2021 | - | no |  |  | email applications only |
| Chaos Genius | YC W2020 | workday | no |  |  | acquired by Flexera; careers link is the Flexera Workday board, not an India startup board |
| Chargebee | curated | - | no |  |  | LinkedIn only |
| CheqUPI | YC S2023 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Cityfurnish | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| CityMall | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Classplus | curated | - | no |  |  | site unreachable |
| ClickPe | YC W2023 | - | no |  |  | Google Form |
| Clinikally | YC S2022 | - | no |  |  | Google Form |
| Cloudphysician | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| CompUp | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Cone | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| CORE | YC S2023 | - | no |  |  | no ATS link on careers page (static + rendered) |
| CoRover | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Coulomb AI | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Country Delight | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Coupl | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Cradle | YC S2020 | - | no |  |  | name collides with the existing "Cradle" entry (Cradle bio, Zurich) - different company; no board found |
| Craze | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Credgenics | curated | zappyhire | no |  |  | careers link goes to Zappyhire (no provider) |
| Cuemath | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Cutshort | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| DealShare | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Decentro | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| DeepSource | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Devtron | curated | - | no |  |  | LinkedIn only |
| Dezerv | curated | custom | no |  |  | own ATS at scout.dezerv.in (no provider) |
| Dhruva Space | curated | custom | no |  |  | jobs rendered on own site from Zoho Recruit API, no public zohorecruit host linked |
| Digi-Prex | YC S2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Ditto Insurance | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Dockup | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| DocVita | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Dost Education | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| DrDroid | YC W2023 | - | no |  |  | YC jobs page only |
| Drip Capital | YC S2015 | recruiterbox | no |  |  | careers link goes to dripcapital.recruiterbox.com (no provider) |
| E2E Networks | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Easebuzz | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| EaseMyTrip | curated | - | no |  |  | Google Form |
| EduRev | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Edyst | YC W2019 | - | no |  |  | site unreachable |
| Eloelo | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| EnKash | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Euler Motors | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Even Healthcare | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Everstage | curated | - | no |  |  | only a files.freshteam.com asset reference; no board |
| Exly | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Explorex | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Facets.cloud | curated | - | no |  |  | Wellfound only |
| FamPay | YC S2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Farmako Healthcare | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| farmtheory | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Fibe | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Fieldproxy | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| FifthTry | YC W2021 | - | no |  |  | site unreachable |
| FinBox | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| FirstCry | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| FlatX | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Floworks | YC W2023 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Flux Auto | YC W2021 | - | no |  |  | email applications only |
| Freo | curated | - | no |  |  | Tally form |
| FrontPage | YC S2021 | - | no |  |  | Notion page |
| FunctionUp (FanPlay) | YC W2021 | - | no |  |  | no careers page found |
| Fynd | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| GimBooks | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Gnani.ai | curated | custom | no |  |  | own careers site careers.gnani.ai (no ATS provider) |
| GoLorry | YC W2016 | - | no |  |  | site unreachable |
| GroMo | YC W2021 | zohorecruit | no |  |  | gromo.zohorecruit.com linked, but only the legacy PortalDetail.na iframe portal; /jobs/Careers redirects to portal.html, which the provider cannot read |
| Gullak Money | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Gupshup | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Haber | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Healthians | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| HealthPlix | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Helloverify | YC W2018 | - | no |  |  | site unreachable |
| Hiration | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Hubilo | curated | - | no |  |  | site unreachable |
| HyperVerge | curated | - | no |  |  | LinkedIn only; Google Form |
| ideaForge | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| IMT Care | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Indifi | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Infer | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| InferEdge | YC W2022 | - | no |  |  | YC jobs page only |
| Infinity | YC W2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Infra.Market | curated | peoplestrong | no | 0 | 0 | imcareers.peoplestrong.com linked; 0 jobs returned |
| Innov8 | YC S2016 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Instahyre | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Ivy Homes | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Jumbotail | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Juno | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kaagaz | YC W2022 | - | no |  |  | YC jobs page only |
| Kailash Labs | YC F2026 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kalam Labs | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Karbon Card | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Keploy | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kissflow | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kiwi | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kosh | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Koshex | YC S2021 | - | no |  |  | YC jobs page only |
| Krutrim | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Kuvera | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| LambdaTest | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Landeed | YC S2022 | - | no |  |  | YC jobs page only |
| Leap Scholar | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Leena AI | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Log9 Materials | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| LogiNext | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Lyearn | curated | - | no |  |  | Notion page |
| M2P Fintech | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| marketfeed | YC S2021 | - | no |  |  | email applications only |
| Material Depot | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Maya Labs | YC S2022 | - | no |  |  | email applications only |
| Media.net | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| MedPiper Technologies, Inc | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Middleware | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Mindgrove Technologies | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Mintifi | curated | keka | no | 0 | 0 | mintifi.keka.com linked; board live but 0 open jobs |
| Moglix | curated | flexiele | no |  |  | careers link goes to moglix.flexiele.com (no provider) |
| Morphle Labs | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Mu Sigma | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Mudrex | YC W2019 | manatal | no |  |  | mudrex.careers-page.com linked; Manatal API 404 for the org |
| Murf AI | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| MyPetrolPump | YC S2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| MySivi | YC W2022 | - | no |  |  | email applications only |
| National Finance Olympiad | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Nector | curated | - | no |  |  | LinkedIn only |
| Neodocs | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Netcore Cloud | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Neysa | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Niramai | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| NoBroker | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Novatr | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| ODWEN | YC S2021 | - | no |  |  | site unreachable |
| OfBusiness | curated | - | no |  |  | email applications only |
| OkCredit | YC S2018 | - | no |  |  | no ATS link on careers page (static + rendered) |
| OneCard | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| OneFin | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Optifye.ai | YC W2025 | - | no |  |  | Tally form |
| OYO | curated | - | no |  |  | LinkedIn only |
| Ozonetel | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Paasa | YC S2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Pay Swifter | YC W2020 | - | no |  |  | site unreachable |
| PayGlocal | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Peoplebox.ai | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Pepper Content | curated | freshteam | no | 0 | 0 | peppercontent-talent.freshteam.com linked; 0 jobs (Freshteam is being shut down) |
| Perseus | YC F2025 | - | no |  |  | email applications only |
| PlanetSpark | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| PolicyBazaar | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Pragmatic Leaders (Ankai Inc) | YC W2021 | - | no |  |  | site unreachable |
| Pratilipi | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| PrimeVault | YC S2022 | - | no |  |  | YC jobs page only |
| Pristyn Care | curated | skillate | no |  |  | careers link goes to pristyncare.skillate.com (no provider) |
| Progcap | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Pulse Active Stations Network | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| QpiAI | curated | - | no |  |  | LinkedIn only |
| Raven | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| RDash | YC W2022 | - | no |  |  | site unreachable |
| Rebel Foods | curated | - | no |  |  | site unreachable |
| Reclaim Protocol | YC W2021 | - | no |  |  | YC jobs page only; Notion page |
| RecordBook | YC W2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Recruit CRM | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Redapto | YC F2025 | - | no |  |  | no ATS link on careers page (static + rendered) |
| RedCarpetUp | YC S2015 | - | no |  |  | site unreachable |
| Redcliffe Labs | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Redcliffe Lifetech | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Refyne | curated | - | no |  |  | email applications only |
| Ressl AI | YC W2026 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Retape | YC W2023 | - | no |  |  | no ATS link on careers page (static + rendered) |
| River | curated | - | no |  |  | email applications only |
| Rivia.AI | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| RocketSDR | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Rooter | curated | - | no |  |  | LinkedIn only |
| Rowboat Labs | YC S2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Rupeek | curated | - | no |  |  | LinkedIn only |
| SalaryBook | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| SaveIN | YC W2022 | - | no |  |  | site unreachable |
| Scaler | curated | - | no |  |  | LinkedIn only |
| Scapia | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Scribe | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Sculpt | YC S2022 | - | no |  |  | site unreachable |
| Seawise Capital | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Sedemac | curated | - | no |  |  | site unreachable |
| Seekho | curated | - | no |  |  | site unreachable |
| Sensibull | curated | - | no |  |  | LinkedIn only; email applications only; Notion page |
| Shadowfax | curated | - | no |  |  | no ATS link on rendered careers page |
| Sigmoid | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| SigTuple | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Simpl | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Simple Energy | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Simplilearn | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Skill-lync | YC W2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Slidely AI | YC S2022 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Snitch | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| SpadeWorks | YC W2022 | - | no |  |  | site unreachable |
| Spark Studio | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Spenny | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Square Yards | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Stable Money | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Stashfin | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Statiq. | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| StayQrious | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Stownest | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Sugar Cosmetics | curated | - | no |  |  | Google Form |
| SuperAPI | YC W2023 | - | no |  |  | no ATS link on careers page (static + rendered) |
| SuperKalam | YC W2023 | - | no |  |  | YC jobs page only |
| Superset | curated | - | no |  |  | careers page has no ATS link (own product domain only) |
| Supr Daily | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| SureBright | YC S2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Swadesi Way | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Swipe | YC S2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Taali Inc | YC W2019 | - | no |  |  | site unreachable |
| TagMango | YC W2020 | - | no |  |  | Notion page |
| TechBiz | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Testbook | curated | - | no |  |  | email applications only; Google Form |
| The Souled Store | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Tilt | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Tonbo Imaging | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| ToolJet | curated | - | no |  |  | Wellfound only |
| Truemeds | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Ultrahuman | curated | zohorecruit | no | 0 | 0 | ultrahuman.zohorecruit.in linked; page jobs list is empty (0 open jobs) |
| Uni Cards | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Unschool | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Unstop | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Urban Ladder | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| UrbanKisaan | YC W2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Vahan | YC S2019 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Vayana Network | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Veera Health | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Vegrow | curated | - | no |  |  | site unreachable |
| Verak | YC W2021 | - | no |  |  | site unreachable |
| Voosh | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Vue.ai (Mad Street Den) | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| WareIQ | YC S2020 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Waybill | YC S2026 | - | no |  |  | no ATS link on careers page (static + rendered) |
| WayCool | curated | - | no |  |  | site unreachable |
| Wifi Dabba, Inc. | YC W2017 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Wingman | YC S2019 | - | no |  |  | site unreachable |
| Wint Wealth | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Xflow | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| xPay | YC W2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Xpressbees | curated | - | no |  |  | no ATS link on rendered careers page |
| yBANQ | YC W2020 | - | no |  |  | site unreachable |
| Yellow Class | curated | - | no |  |  | site unreachable |
| Yenmo | YC W2024 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Zaggle | curated | - | no |  |  | LinkedIn only |
| Zealth | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Zerodha | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| ZiffyHomes | YC S2018 | - | no |  |  | no ATS link on careers page (static + rendered) |
| zingbus | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Zipy | curated | - | no |  |  | LinkedIn only |
| ZOKO | YC W2021 | - | no |  |  | no ATS link on careers page (static + rendered) |
| Zomato (Eternal) | curated | - | no |  |  | no ATS link on careers page (static + rendered) |
| Zoomcar | curated | - | no |  |  | LinkedIn only |
