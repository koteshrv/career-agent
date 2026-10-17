# India BFSI batch — verification report

Generated 2026-10-18. Each added entry was verified with one `node sources/bridge.mjs '<entry>'` run. "India jobs" counts rows whose location or title names India or an Indian city/state (never a bare "IN"); it undercounts boards with branch-level locations such as "PANIPAT, NORTH-2, TERRITORY-II".

## Counts

- Tried: 333
- Added: 25
- Duplicate (already in providers.json or another batch file): 77
- Blocked (403/WAF/challenge): 26
- No board (PSU notices, CV form, email or LinkedIn only, or no careers page): 82
- Needs module (custom site or an unsupported ATS): 98
- Board found but 0 jobs or erroring on the live run: 14
- Unresolved (SPA with no discoverable source, or unreachable): 11

## ATS mix (added)

darwinbox 4, zwayam 3, oraclecloud 3, zohorecruit 3, peoplestrong 2, successfactors 2, ripplehire 2, lever 2, skima 1, trakstar 1, ashby 1, workday 1

## Needs module, by platform

own HTML page 44, own JSON API 21, workline 10, zappyhire 4, zinghr 3, wellfound 3, own page, apply via LinkedIn/Wellfound 3, talentrecruit 2, uknowva 2, zigtal 1, hrone 1, adrenalin 1, qandle 1, reczee 1, webhr 1

Workline (`*.workline.hr/CPortal/GeneralOpening.aspx`, ASP.NET, data from the PageMethod `generalopening.aspx/GetCurrentopening`) is the most common real platform: SBI MF, CARE Ratings, L&T Finance (self-hosted at myltfs.ltfs.com), Can Fin Homes, SMFG India Credit, Truhome, Suryoday SFB, Unity SFB, WhiteOak and PNB MetLife. Next come Zappyhire (Federal Bank, HDB Financial, Credgenics, Ditto) and ZingHR (DCB Bank, HDFC AMC, LoanTap).

## Notes for maintainers

- Bajaj General's Zwayam tenant answers on `apic2.zwayam.com/jobs/search`; `public.zwayam.com` returns an error body for it. The entry sets `api_url` accordingly.
- Karur Vysya Bank is a Zwayam careersite, but Incapsula challenges a headless load, so its company id could not be read. It is marked blocked.
- Paytm Money hires through the parent Paytm board. providers.json has Paytm on Lever `paytmpayments`, while paytm.com/careers links Lever `paytm`, a separate board that may be worth checking.
- Muthoot FinCorp is the Muthoot Pappachan Group PeopleStrong tenant (about 14.8k postings). It may include sister companies.
- Kotak Mahindra AMC and Stable Money tenants came from search, not from the company's own careers page, which was either blocked or missing. Each live run returned jobs matching that employer.

## Companies

| company | sector | ATS | added? | jobs | India jobs | notes |
|---|---|---|---|---|---|---|
| Kotak Mahindra AMC | amc | skima | yes | 1 | 1 | Official kotakmf.com careers is Radware-blocked; Skima tenant found via search, live run returns Kotak AMC roles. |
| Nippon Life India Asset Management | amc | oraclecloud | yes | 215 | 215 | View Job Openings links Oracle CX_1. |
| Axis Securities | broker | ripplehire | yes | 77 | 67 | AxisDirect careers links RippleHire axissecurities with token. |
| SMC Global Securities | broker | darwinbox | yes | 3 | 3 | Footer links darwinbox mysmcdbx. |
| Bureau | fintech | ashby | yes | 19 | 19 | jobs.bureau.id embeds jobs.ashbyhq.com/bureau. |
| Easebuzz | fintech | trakstar | yes | 35 | 35 | Careers page links easebuzz.hire.trakstar.com. |
| FamPay | fintech | lever | yes | 17 | 17 | famapp.in/jobs calls api.lever.co/v0/postings/fampay. |
| Freecharge | fintech | ripplehire | yes | 4 | 4 | Careers page links RippleHire with token. |
| Stable Money | fintech | lever | yes | 17 | 17 | No careers link on stablemoney.in; Lever board found via search, live run returns its Bengaluru roles. |
| StockEdge / Elearnmarkets | fintech | zohorecruit | yes | 1 | 1 | Elearnmarkets careers links Zoho Recruit stockedge. |
| Shubham Housing Development Finance | hfc | darwinbox | yes | 69 | 69 | Official page links darwinbox shubhamfinance. |
| Axis Max Life Insurance | insurance | zwayam | yes | 750 | 672 | Zwayam careersite career.axismaxlife.com (company id 15865, captured from the page's own search POST). |
| Bajaj General Insurance | insurance | zwayam | yes | 283 | 196 | Zwayam careersite jobs.bajajgeneral.com; this tenant answers on apic2.zwayam.com (public.zwayam.com returns an error body). Company id 15061 from the page. |
| Generali Central Life Insurance | insurance | successfactors | yes | 246 | 245 | Life arm (ex Future Generali India Life); SF RMK board careers.gclife.com linked from generalicentrallife.com. |
| InsuranceDekho | insurance | darwinbox | yes | 1 | 1 | View All Jobs links insurancedekho.darwinbox.in. |
| Riskcovry | insurance | zohorecruit | yes | 8 | 8 | Official page embeds Zoho Recruit riskcovry.zohorecruit.in. |
| Tata AIG General Insurance | insurance | successfactors | yes | 72 | 54 | Redirects to careers.tataaig.com, SF RMK (career10). |
| Universal Sompo General Insurance | insurance | oraclecloud | yes | 154 | 154 | Careers link goes to Oracle CX_1. |
| KFin Technologies | market-infra | peoplestrong | yes | 10 | 10 | careers.kfintech.com links PeopleStrong tenant. |
| NPCI | market-infra | zohorecruit | yes | 139 | 139 | npci.org.in careers runs on Zoho Recruit at careers.npci.org.in (custom domain). |
| Clix Capital | nbfc | darwinbox | yes | 44 | 44 | Careers page links tenant clixhrconnect. |
| Credit Saison India | nbfc | workday | yes | 94 | 44 | Workday site Credit_Saison_India (tenant saison wd102), linked from creditsaison.in/careers. |
| Muthoot FinCorp | nbfc | peoplestrong | yes | 14850 | 5781 | Muthoot Pappachan Group PeopleStrong tenant (mpgcareers) linked from muthootfincorp.com; ~14.8k mostly branch-level postings, may include group sister companies. |
| SBI Card | nbfc | oraclecloud | yes | 122 | 122 | Careers page links Oracle CX_33. |
| CRISIL | rating | zwayam | yes | 604 | 562 | Zwayam careersite career.crisil.com (company id 15438 from its bundle config). |
| Aditya Birla Sun Life AMC | amc | peoplestrong | duplicate |  |  | Group PeopleStrong tenant already present (Aditya Birla Group). |
| Axis Mutual Fund | amc | ripplehire | duplicate |  |  | Already in providers.json |
| Groww AMC | amc | greenhouse | duplicate |  |  | Groww Greenhouse present. |
| HSBC Asset Management India | amc | eightfold | duplicate |  |  | Group HSBC board already present (eightfold). |
| Invesco Asset Management India | amc | darwinbox | duplicate |  |  | Already in providers.json |
| Motilal Oswal AMC | amc | turbohire | duplicate |  |  | Group hires via Motilal Oswal TurboHire (present). |
| Navi AMC | amc | turbohire | duplicate |  |  | Navi group TurboHire present. |
| Sundaram Mutual Fund | amc | darwinbox | duplicate |  |  | Already in providers.json |
| Axis Bank | bank | ripplehire | duplicate |  |  | Already in providers.json |
| HDFC Bank | bank | ripplehire | duplicate |  |  | Already in providers.json |
| IDFC First Bank | bank | phenom | duplicate |  |  | Already in providers.json |
| IndusInd Bank | bank | ripplehire | duplicate |  |  | Already in providers.json |
| Kotak Mahindra Bank | bank | oraclecloud | duplicate |  |  | Already in providers.json |
| RBL Bank | bank | peoplestrong | duplicate |  |  | Already in providers.json |
| Angel One | broker | mynexthire | duplicate |  |  | Already in providers.json |
| Avendus Capital | broker | darwinbox | duplicate |  |  | Darwinbox avendus already present. |
| Dhan | broker | keka | duplicate |  |  | Keka dhan already present. |
| Fyers | broker | - | duplicate |  |  | Zoho Recruit already in seeder-startup-batch. |
| Groww | broker | greenhouse | duplicate |  |  | Already in providers.json |
| HDFC Securities | broker | darwinbox | duplicate |  |  | Already in providers.json |
| Kotak Investment Banking / Alternate Assets | broker | oracle | duplicate |  |  | Kotak group Oracle board present. |
| Kotak Securities | broker | darwinbox | duplicate |  |  | Already in providers.json |
| Motilal Oswal | broker | turbohire | duplicate |  |  | Already in providers.json |
| Paytm Money | broker | lever | duplicate |  |  | Hires via parent Paytm board (jobs.lever.co/paytm); Paytm already present (lever paytmpayments). Lever slug 'paytm' is a separate board worth a maintainer look. |
| Upstox | broker | darwinbox | duplicate |  |  | Already in providers.json |
| BharatPe | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| Cashfree Payments | fintech | kula | duplicate |  |  | Already in providers.json |
| CRED | fintech | lever | duplicate |  |  | Already in providers.json |
| Ezetap | fintech | razorpay | duplicate |  |  | Merged into Razorpay (present). |
| Fi | fintech | lever | duplicate |  |  | Already in providers.json |
| IDfy | fintech | turbohire | duplicate |  |  | TurboHire IDfy already in providers.json. |
| Jupiter | fintech | keka | duplicate |  |  | Already in providers.json |
| Juspay | fintech | juspay | duplicate |  |  | Already in providers.json |
| Karza | fintech | perfios | duplicate |  |  | Now Perfios (present). |
| KreditBee | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| Lendingkart | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| MobiKwik | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| Navi | fintech | turbohire | duplicate |  |  | Already in providers.json |
| Open | fintech | keka | duplicate |  |  | Already in providers.json |
| Paytm | fintech | lever | duplicate |  |  | Already in providers.json |
| PayU | fintech | successfactors | duplicate |  |  | Already in providers.json |
| Perfios | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| PhonePe | fintech | smartrecruiters | duplicate |  |  | Already in providers.json |
| Pine Labs | fintech | darwinbox | duplicate |  |  | Already in providers.json |
| Razorpay | fintech | greenhouse | duplicate |  |  | Already in providers.json |
| Salt (salt.pe) | fintech | dover | duplicate |  |  | Dover board already in seeder-startup-batch. |
| Slice | fintech | kula | duplicate |  |  | Already in providers.json |
| smallcase / Tickertape | fintech | - | duplicate |  |  | PyjamaHR smallcase present. |
| Volopay | fintech | dover | duplicate |  |  | Dover board already in seeder-startup-batch. |
| Yubi | fintech | zohorecruit | duplicate |  |  | Already in providers.json |
| Zeta | fintech | lever | duplicate |  |  | Already in providers.json |
| Acko | insurance | kula | duplicate |  |  | Already in providers.json |
| Acko Life Insurance | insurance | kula | duplicate |  |  | Group Kula board 'acko' already present. |
| Aditya Birla Health Insurance | insurance | peoplestrong | duplicate |  |  | Group PeopleStrong tenant abgcareers, already in providers.json as Aditya Birla Group. |
| Aditya Birla Sun Life Insurance | insurance | peoplestrong | duplicate |  |  | Group PeopleStrong tenant abgcareers, already in providers.json as Aditya Birla Group. |
| Digit Insurance | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| IndiaFirst Life Insurance | insurance | darwinbox | duplicate |  |  | darwinbox elifefirst already present as IndiaFirst Life Insurance. |
| Kotak Life | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| Kotak Mahindra Life Insurance | insurance | darwinbox | duplicate |  |  | Same as existing Kotak Life darwinbox. |
| ManipalCigna Health Insurance | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| Navi General Insurance | insurance | turbohire | duplicate |  |  | Navi group TurboHire already present. |
| Niva Bupa Health Insurance | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| Reliance General Insurance | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| SBI Life Insurance | insurance | darwinbox | duplicate |  |  | Already in providers.json |
| Tata AIA Life Insurance | insurance | ripplehire | duplicate |  |  | Already in providers.json |
| Aditya Birla Capital | nbfc | peoplestrong | duplicate |  |  | Group PeopleStrong tenant abgcareers already in providers.json (Aditya Birla Group). |
| Bajaj Finserv | nbfc | peoplestrong | duplicate |  |  | Already in providers.json (Bajaj Finance BFL tenant) |
| Godrej Capital | nbfc | phenom | duplicate |  |  | Godrej group Phenom board already in providers.json as Godrej. |
| Hero FinCorp | nbfc | darwinbox | duplicate |  |  | Already in providers.json |
| IIFL Group | nbfc | darwinbox | duplicate |  |  | Already in providers.json |
| Piramal Finance | nbfc | darwinbox | duplicate |  |  | Already in providers.json |
| Sundaram Finance | nbfc | darwinbox | duplicate |  |  | Already in providers.json |
| Tata Capital | nbfc | oraclecloud | duplicate |  |  | Already in providers.json |
| Vivriti Capital | nbfc | darwinbox | duplicate |  |  | Already in providers.json. |
| AU Small Finance Bank | sfb | darwinbox | duplicate |  |  | Already in providers.json |
| Equitas Small Finance Bank | sfb | peoplestrong | duplicate |  |  | Already in providers.json |
| North East Small Finance Bank (slice) | sfb | kula | duplicate |  |  | Same Kula board as existing Slice entry. |
| Baroda BNP Paribas AMC | amc | own JSON API | needs module |  |  | https://www.barodabnpparibasmf.in/careers — Own jQuery AJAX POST careers/search endpoint. |
| Canara Robeco AMC | amc | own HTML page | needs module |  |  | https://www.canararobeco.com/careers/job-opportunities/ — WordPress server-rendered cards. |
| Dezerv | amc | own JSON API | needs module |  |  | https://www.dezerv.in/careers/ — Gatsby page, roles from own API nexus.dezerv.in. |
| HDFC AMC | amc | zinghr | needs module |  |  | https://www.hdfcfund.com/careers — ZingHR embedded career website. |
| LIC Mutual Fund | amc | own HTML page | needs module |  |  | https://www.licmf.com/about/careers — Server-rendered list, details via POST /get-career-details. |
| Mirae Asset Investment Managers India | amc | own JSON API | needs module |  |  | https://www.miraeassetmf.co.in/careers — Own JSON AjaxService endpoints (GetCurrentOpeningDetails). |
| PPFAS Mutual Fund | amc | own HTML page | needs module |  |  | https://amc.ppfas.com/about-us/we-are-hiring/ — Server-rendered HTML job cards, detail job-detail.php?id=<n>. |
| SBI Funds Management | amc | workline | needs module |  |  | https://www.sbimf.com/careers — Workline CPortal; data via POST generalopening.aspx/GetCurrentopening (ASP.NET PageMethod JSON). |
| Tata Asset Management | amc | own HTML page | needs module |  |  | https://www.tatamutualfund.com/human-resources — Own ASP.NET HR portal (tamlhrconnect.com) current-openings page. |
| Union Asset Management | amc | own JSON API | needs module |  |  | https://www.unionmf.com/about-us/careers — Sitefinity JSON GET /api/default/jobdetails. |
| UTI AMC | amc | own JSON API | needs module |  |  | https://www.utimf.com/careers — Angular SPA over Drupal JSON API /api/career-at-uti (job_title, job_description_summary). |
| Waterfield Advisors | amc | own HTML page | needs module |  |  | https://waterfieldadvisors.com/careers — Next.js server-rendered list /careers/<slug>. |
| WhiteOak Capital | amc | workline | needs module |  |  | https://mf.whiteoakamc.com/ — Workline CPortal app622. |
| City Union Bank | bank | own HTML page | needs module |  |  | https://www.cityunionbank.com/careers — In-house Oracle APEX/ORDS careers app (session-based HTML). |
| CSB Bank | bank | own HTML page | needs module |  |  | https://www.csb.bank.in/careers — Job list in page HTML, apply by mailto; Radware blocks curl. |
| DCB Bank | bank | zinghr | needs module |  |  | https://www.dcb.bank.in/careers — ZingHR embedded career website. |
| Federal Bank | bank | zappyhire | needs module |  |  | https://www.federal.bank.in/careers — Apply Now links Zappyhire tenant; main site behind Radware. |
| ICICI Bank | bank | own JSON API | needs module |  |  | https://careers.icici.bank.in/CareerApplicant/Career/Home/ — In-house React SPA, obfuscated bundle; JSON API not recovered statically. |
| South Indian Bank | bank | own HTML page | needs module |  |  | https://www.southindianbank.bank.in/careers — Custom notice-based recruitment portal (drives); main site Akamai 403. |
| 5paisa Capital | broker | own HTML page | needs module |  |  | https://www.5paisa.com/careers — Drupal server-rendered pages /careers/job-<n> (~6). |
| Anand Rathi | broker | own HTML page | needs module |  |  | https://anandrathi.com/career — Next.js server-rendered job list. |
| Choice International | broker | qandle | needs module |  |  | https://choiceindia.com/career — Qandle HRMS jobs (hrconnect.qandle.com). |
| Geojit Financial Services | broker | own HTML page | needs module |  |  | https://www.geojit.com/career — ASP.NET WebForms server-rendered list (postback apply). |
| ICICI Securities | broker | own JSON API | needs module |  |  | https://www.icicisecurities.com/careers-current-opening — Own JSON POST endpoint /get-branches (job_title, all_location). |
| Nirmal Bang | broker | own HTML page | needs module |  |  | https://www.nirmalbang.com/static/career.aspx — ASP.NET server-rendered openings. |
| Religare Broking | broker | adrenalin | needs module |  |  | https://www.religareonline.com/ — Adrenalin eSystems candidate microsite (religarebroking.myadrenalin.com). |
| Sahi | broker | own HTML page | needs module |  |  | https://www.sahi.com/career — Own page ~14 server-rendered roles. |
| Sharekhan | broker | own HTML page | needs module |  |  | https://www.sharekhan.com/careers — Server-rendered HTML table #tblCurrentJobList. |
| BriskPe | fintech | own HTML page | needs module |  |  | https://www.briskpe.com/careers/ — WordPress open-roles list behind Cloudflare. |
| CredAble | fintech | own HTML page | needs module |  |  | https://credable.in/career/ — WordPress WP Job Openings (awsm) plugin. |
| Credgenics | fintech | zappyhire | needs module |  |  | https://www.credgenics.com/ — Zappyhire board recruitcareers.zappyhire.com/en/credgenics. |
| Decentro | fintech | wellfound | needs module |  |  | https://decentro.tech/careers — Links only Wellfound/AngelList jobs (no module). |
| Fello | fintech | wellfound | needs module |  |  | https://fello.in/careers — Wellfound profile only (no module). |
| FinBox | fintech | reczee | needs module |  |  | https://www.finbox.in/careers — Reczee embed (jobs.reczee.com/finbox); JSON app.reczee.com/api/v1/requisitions/get-open-requisitions?company_slug=finbox. |
| HyperVerge | fintech | own page, apply via LinkedIn/Wellfound | needs module |  |  | https://hyperverge.co/careers/ — WordPress list; apply via LinkedIn/Google Forms. |
| Indifi | fintech | hrone | needs module |  |  | https://www.indifi.com/careers — Job list on page; apply via HROne app.hrone.cloud/apply-job?dc=indifi (no module). |
| Kaleidofin | fintech | own HTML page | needs module |  |  | https://www.kaleidofin.com/careers — Server-rendered role pages + Instahyre. |
| LoanTap | fintech | zinghr | needs module |  |  | https://loantap.in/career/ — ZingHR portal PostToWebSiteInfo/IJ5X7-BNT5F-7NMFG. |
| M2P Fintech | fintech | own JSON API | needs module |  |  | https://careers.m2pfintech.com/view-jobs/ — Next.js portal with own JSON GET /api/job-list/ (23 jobs; looks like a Darwinbox feed proxy). |
| Pay10 | fintech | webhr | needs module |  |  | https://pay10.com/careers/ — WebHR careers pay10.webhr.co/hr/careers/. |
| PayGlocal | fintech | own HTML page | needs module |  |  | https://payglocal.in/careers — Server-rendered HTML list (~10) /careers/<slug>. |
| Propelld | fintech | wellfound | needs module |  |  | https://propelld.com/careers — Links only Wellfound jobs. |
| Rupeek | fintech | own page, apply via LinkedIn/Wellfound | needs module |  |  | https://rupeek.com/careers — Server-rendered cards all linking LinkedIn job views. |
| Spice Money | fintech | own HTML page | needs module |  |  | https://www.spicemoney.com/corporate/careers/ — Next.js server-rendered list (1 role). |
| Stashfin | fintech | own HTML page | needs module |  |  | https://www.stashfin.com/careers — Static server-rendered role list, no apply links. |
| Uni Cards | fintech | own HTML page | needs module |  |  | https://careers.uni.cards/ — Next.js SSR portal, jobs in __NEXT_DATA__ (currently empty). |
| Vayana Network | fintech | own HTML page | needs module |  |  | https://www.vayana.com/careers/ — WordPress job-openings page, currently 'No Openings'. |
| Xflow | fintech | own JSON API | needs module |  |  | https://www.xflowpay.com/careers — Astro site, job JSON in island props (Builder.io CMS). |
| Zaggle | fintech | own page, apply via LinkedIn/Wellfound | needs module |  |  | https://www.zaggle.in/careers — Server-rendered Open Roles list; apply via LinkedIn. |
| Aavas Financiers | hfc | own HTML page | needs module |  |  | https://www.aavas.in/career — Server-rendered HTML list, detail /job-description/<b64>/<b64>. |
| Can Fin Homes | hfc | workline | needs module |  |  | https://www.canfinhomes.com/ — Workline CPortal. |
| Home First Finance | hfc | own JSON API | needs module |  |  | https://homefirstindia.com/careers — Own Angular SPA, backend blue.homefirstindia.com; API in lazy chunks. |
| PNB Housing Finance | hfc | own JSON API | needs module |  |  | https://www.pnbhousing.com/career-job — Liferay portlet; jobs via resource URL jobsearch?p_p_lifecycle=2&p_p_resource_id=/searchJobs (JSON-ish). |
| Truhome Finance | hfc | workline | needs module |  |  | https://www.truhomefinance.in/careers — Workline CPortal. |
| Vastu Housing Finance | hfc | own HTML page | needs module |  |  | https://www.vastuhfc.com/careers — Server-rendered HTML job cards /career-openings. |
| Canara HSBC Life Insurance | insurance | uknowva | needs module |  |  | https://www.canarahsbclife.com/careers/vacancies — uKnowva HRMS job portal. |
| Ditto Insurance | insurance | zappyhire | needs module |  |  | https://joinditto.in/ — Zappyhire board. |
| Generali Central General Insurance | insurance | own JSON API | needs module |  |  | https://www.generalicentralinsurance.com/current-openings — Own client-rendered current-openings page (/current-openings-detail); API not identified. |
| HDFC Life | insurance | own JSON API | needs module |  |  | https://www.hdfclife.com/hdfc-careers/ — Custom portal; js/custom.js calls mist.api-hdfclife.com/career-portal/* with encrypted payloads (token+IV). |
| IndusInd Nippon Life Insurance | insurance | own HTML page | needs module |  |  | https://www.indusindnipponlife.com/current-openings — Liferay page, 0 openings listed. |
| PNB MetLife | insurance | workline | needs module |  |  | https://www.pnbmetlife.com/careers.html — Workline HRMS candidate portal (ASP.NET). |
| Pramerica Life Insurance | insurance | own HTML page | needs module |  |  | https://pramericalife.in/career — Server-rendered Open Vacancies (~16), CV form with OTP. |
| RenewBuy | insurance | talentrecruit | needs module |  |  | https://www.renewbuy.com/ — TalentRecruit career page. |
| SecureNow | insurance | own JSON API | needs module |  |  | https://www.securenow.in/careers — Own JSON API securenow.in/pam/api/v1/jobapplication/get-all-jobs. |
| Shriram General Insurance | insurance | own HTML page | needs module |  |  | https://www.shriramgi.com/careers — Server-rendered HTML list linking career_details?job=<id>. |
| Shriram Life Insurance | insurance | own JSON API | needs module |  |  | https://www.shriramlife.com/discover/careers — Angular SSR page with own opportunities list (1 job); API not identified. |
| Arohan Financial Services | mfi | own HTML page | needs module |  |  | https://www.arohan.in/careers/current-openings/ — WordPress HTML table (~9 roles). |
| CreditAccess Grameen | mfi | own HTML page | needs module |  |  | https://www.creditaccessgrameen.in/join-us/current-openings/ — WordPress HTML list (~14 roles), apply via SurveyMonkey. |
| Fusion Finance | mfi | own JSON API | needs module |  |  | https://fusionfin.com/careers/ — WordPress WP Job Openings plugin; public WP REST JSON. |
| IIFL Samasta Finance | mfi | own HTML page | needs module |  |  | https://iiflsamasta.com/careers/ — Elementor job cards (~5), apply via Zoho Forms. |
| Spandana Sphoorty | mfi | own HTML page | needs module |  |  | https://www.spandanasphoorty.com/current-openings — Static HTML page with inline JDs; broken TLS chain. |
| Svatantra Microfin | mfi | own JSON API | needs module |  |  | https://www.svatantramicrofin.com/careers/job-opening — Next.js SSR, jobs in __NEXT_DATA__ (Strapi). |
| Ambit Finvest | nbfc | own HTML page | needs module |  |  | https://www.ambit.co/careers/ — Group WordPress job cards (server-rendered). |
| Aye Finance | nbfc | own HTML page | needs module |  |  | https://www.ayefin.com/careers/join-us — Next.js page, jobs embedded in SSR/RSC payload. |
| Capri Global Capital | nbfc | own HTML page | needs module |  |  | https://www.capriloans.in/careers/ — Own CMS role table, currently 0 rows. |
| Cholamandalam Investment and Finance | nbfc | zigtal | needs module |  |  | https://www.cholamandalam.com/careers — Zigtal.ai Next.js app behind next-auth; public list unconfirmed. |
| Fibe | nbfc | own HTML page | needs module |  |  | https://www.fibe.in/careers/ — Next.js careers page, 'No Jobs found', endpoint not exposed. |
| HDB Financial Services | nbfc | zappyhire | needs module |  |  | https://www.hdbfs.com/careers — Zappyhire multitenant frontend; JSON https://hdbfs.zappyhire-multitenant-be-prod.zappyhire.com/api/jobs/jobsearch/. |
| Hinduja Leyland Finance | nbfc | own JSON API | needs module |  |  | https://www.hindujaleylandfinance.com/careers.php — Own React SPA on Laravel JSON API /job_portal_new/public/api/ (expired TLS cert). |
| IndoStar Capital Finance | nbfc | uknowva | needs module |  |  | https://www.indostarcapital.com/job-portal — iframes indostar.uknowva.com/job-portal (uKnowva). |
| L&T Finance | nbfc | workline | needs module |  |  | https://www.ltfinance.com/careers — Self-hosted Workline CPortal GeneralOpening.aspx (ASP.NET HTML). |
| Manappuram Finance | nbfc | own HTML page | needs module |  |  | https://www.manappuram.com/careers — Self-hosted ASP.NET HR portal hr.manappuram.com/macarrier/.../jobOpenings.aspx (503 at test). |
| Moneyboxx Finance | nbfc | own HTML page | needs module |  |  | https://moneyboxxfinance.com/careers — Server-rendered job tabs with apply modal. |
| Muthoot Finance | nbfc | own HTML page | needs module |  |  | https://www.muthootfinance.com/careers — South: career.muthootfinance.com (refused connection); rest of India: PDF vacancy lists on cdn. |
| Northern Arc Capital | nbfc | own HTML page | needs module |  |  | https://www.northernarc.com/career-listing — Server-rendered HTML Open Positions list with inline form. |
| OfBusiness / Oxyzo | nbfc | own HTML page | needs module |  |  | https://www.ofbcareers.com/categories — Wix site with job collection pages; apply by email. |
| Paisalo Digital | nbfc | own HTML page | needs module |  |  | https://www.paisalo.in/home/career — Static role tiles, mostly 'no vacancy'. |
| Poonawalla Fincorp | nbfc | own JSON API | needs module |  |  | https://poonawallafincorp.com/career — Own Next.js portal with OTP login; JSON API behind /api/handshake token. |
| Shriram Finance | nbfc | own JSON API | needs module |  |  | https://www.shriramfinance.in/careers — Own Next.js site, openings server-rendered with ?page=N; /api/v1/current-opening JSON returns 401 directly. |
| SMFG India Credit | nbfc | workline | needs module |  |  | https://www.smfgindiacredit.com/careers.aspx — Workline CPortal. |
| TVS Credit Services | nbfc | talentrecruit | needs module |  |  | https://www.tvscredit.com/careers/current-openings/ — TalentRecruit tenant. |
| Fino Payments Bank | payments-bank | own HTML page | needs module |  |  | https://www.fino.bank.in/company/careers — CMS 'Open Roles' block, currently 'No Roles Found'. |
| CARE Ratings (CareEdge) | rating | workline | needs module |  |  | https://www.careratings.com/careers — Workline CPortal. |
| ICRA | rating | own HTML page | needs module |  |  | https://www.icra.in/Home/Careers — Server-rendered category pages /Media/Jobs?positionId=1..3. |
| Suryoday Small Finance Bank | sfb | workline | needs module |  |  | https://suryoday.bank.in/careers/ — Workline candidate portal. |
| Ujjivan Small Finance Bank | sfb | own JSON API | needs module |  |  | https://www.ujjivansfb.bank.in/careers-home — Next.js/Strapi explore-jobs page showing 0 jobs; data source not found. |
| Unity Small Finance Bank | sfb | workline | needs module |  |  | https://unity.bank.in/careers — Workline CPortal. |
| Utkarsh Small Finance Bank | sfb | own HTML page | needs module |  |  | https://www.utkarsh.bank.in/careers — Server-rendered HTML job list (~15), /form-apply-job/?jobkey=<b64>. |
| DSP Asset Managers | amc | skima | no (board empty/erroring) | 0 | 0 | Linked Skima tenant currently serves Skima's internal-server-error page. Live run error: skima: response is not a Skima careers page (marker missing) |
| Axis Capital | broker | ripplehire | no (board empty/erroring) | 0 | 0 | Linked RippleHire axiscapital tenant; live run 0 jobs. |
| Prabhudas Lilladher | broker | darwinbox | no (board empty/erroring) | 0 | 0 | Careers page links legacy darwinbox plindiahrms job ids; live run 0 jobs (links look stale). |
| ET Money | fintech | - | no (board empty/erroring) | 0 | 0 | Homepage links Zoho Recruit etmoney; live run 0 jobs. |
| Innoviti | fintech | darwinbox | no (board empty/erroring) | 0 | 0 | Links darwinbox myinnoviti (legacy path); live run 0 jobs. |
| Jodo | fintech | keka | no (board empty/erroring) | 0 | 0 | Embeds Keka widget jodo.keka.com; keka module errors 'no organisation id' on the tenant careers page. Live run error: keka: no organisation id found on https://jodo.keka.com/careers/ — the page layout may have changed |
| Setu | fintech | turbohire | no (board empty/erroring) | 0 | 0 | Links Pine Labs Group TurboHire org 0c477d09...; live run returned 0 jobs. |
| Chola MS General Insurance | insurance | peoplestrong | no (board empty/erroring) |  |  | Careers page links careers-cholams.peoplestrong.com/portal/job/joblist. Board API live (totalRecords 0) at test time. |
| Edelweiss Life Insurance | insurance | darwinbox | no (board empty/erroring) | 0 | 0 | Official page links edelweisstokio.darwinbox.in (v1 path). Live run error: HTTP 500 |
| Liberty General Insurance | insurance | icims | no (board empty/erroring) | 0 | 0 | Careers page links careersindia-libertymutual.icims.com. |
| Raheja QBE General Insurance | insurance | workday | no (board empty/erroring) | 0 | 0 | Links global QBE Workday (qbe/QBE-Careers); CXS API returns total 0. |
| Mintifi | nbfc | keka | no (board empty/erroring) | 0 | 0 | Embeds Keka widget mintifi.keka.com; live run 0 jobs. |
| CRIF High Mark | rating | - | no (board empty/erroring) | 28 | 0 | Global CRIF SF RMK board: 28 jobs, 0 in India at test time; not added. |
| Shivalik Small Finance Bank | sfb | darwinbox | no (board empty/erroring) | 0 | 0 | Homepage links darwinbox tenant shivalik; live run returned 0 jobs (legacy page loads no job API). |
| 360 ONE WAM | amc | - | blocked |  |  | https://www.360.one/ — No careers link; WebFetch 403. |
| Edelweiss Alternatives (EAAA) | amc | - | blocked |  |  | https://eaaa.in/careers — 403 / TLS failure. |
| Edelweiss AMC | amc | - | blocked |  |  | https://www.edelweissmf.com/careers — 403 to curl and WebFetch; CVs by email. |
| ICICI Venture | amc | - | blocked |  |  | https://www.iciciventure.com/careers — 503 to curl and WebFetch. |
| Julius Baer India | amc | - | blocked |  |  | https://www.juliusbaer.com/en/careers/ — 403 to curl and WebFetch. |
| Karur Vysya Bank | bank | zwayam | blocked |  |  | https://careers.karurvysya.bank.in/karurvysyabank/ — Zwayam careersite behind Incapsula; headless load got only the challenge, companyId not obtainable. |
| Yes Bank | bank | oracle | blocked |  |  | https://www.yes.bank.in/work-with-us/career-opportunities — Oracle Content SPA (VBCS backend yblvbcs.yes.bank.in); openings link not visible statically. Headless load fails with HTTP2 protocol error (bot wall). |
| INDmoney | fintech | - | blocked |  |  | https://www.indmoney.com/careers — curl 403; no ATS seen. |
| OneCard (FPL Technologies) | fintech | - | blocked |  |  | https://www.getonecard.app/careers/ — fplabs.tech/careers behind Sucuri bot challenge. |
| Care Health Insurance | insurance | - | blocked |  |  | https://www.careinsurance.com/careers.html — 403 to curl and WebFetch; careers FAQ says email resume. |
| ICICI Lombard | insurance | - | blocked |  |  | https://www.icicilombard.com/careers — 403 to curl and WebFetch. |
| ICICI Prudential Life Insurance | insurance | - | blocked |  |  | https://www.iciciprulife.com/insurance-careers.html — Whole domain 403 to curl and WebFetch. |
| Royal Sundaram General Insurance | insurance | - | blocked |  |  | https://www.royalsundaram.in/careers — 403 to curl and WebFetch; search snippet suggests own custom listing. |
| Star Health Insurance | insurance | - | blocked |  |  | https://www.starhealth.in/careers — curl connection reset; WebFetch 403. |
| Star Union Dai-ichi Life Insurance | insurance | - | blocked |  |  | https://www.sudlife.in/careers — 403 to curl and WebFetch. |
| Zurich Kotak General Insurance | insurance | - | blocked |  |  | https://www.zurichkotak.com/careers — curl 404 (client-routed), WebFetch 403; ATS not seen. |
| Bharat Connect (NBBL) | market-infra | - | blocked |  |  | https://www.bharat-connect.com/careers/ — Careers page 503/timeout; parent NPCI board may carry NBBL roles. |
| CCIL | market-infra | - | blocked |  |  | https://www.ccilindia.com/careers — Akamai 503. |
| MCX | market-infra | - | blocked |  |  | https://www.mcxindia.com/careers — 403 to curl and WebFetch. |
| NCDEX | market-infra | - | blocked |  |  | https://www.ncdex.com/careers — JS fingerprint challenge. |
| Asirvad Micro Finance | mfi | - | blocked |  |  | https://www.asirvadmicrofinance.co.in/careers — Prophaze WAF 503. |
| Edelweiss Financial Services | nbfc | - | blocked |  |  | https://www.edelweissfin.com/careers — 403 to curl and WebFetch. |
| Electronica Finance | nbfc | - | blocked |  |  | https://www.electronicafinance.com/careers — Radware bot manager. |
| Kinara Capital | nbfc | - | blocked |  |  | https://kinaracapital.com/careers — careers.kinaracapital.com TLS handshake fails; main site Cloudflare. |
| Mahindra Finance | nbfc | - | blocked |  |  | https://www.mahindrafinance.com/careers — 403 to curl and WebFetch. |
| ESAF Small Finance Bank | sfb | - | blocked |  |  | https://www.esaf.bank.in/career/careers/ — Akamai 403 to curl and WebFetch. |
| Bandhan AMC | amc | - | no board |  |  | https://www.bandhanamc.com/join-us/ — CV upload form only. |
| Quant Mutual Fund | amc | - | no board |  |  | https://quantmutual.com/ — Careers link is '#'. |
| Wright Research | amc | - | no board |  |  | https://www.wrightresearch.in/job/ — No roles. |
| Bandhan Bank | bank | - | no board |  |  | https://bandhan.bank.in/careers — 'View all openings' leads to a CV-upload form with OTP; no job list. |
| Bank of Baroda | bank | - | no board |  |  | https://bankofbaroda.bank.in/career/current-opportunities — PSU notices (gov-notices agent). |
| Canara Bank | bank | - | no board |  |  | https://www.canarabank.bank.in/pages/Recruitment — PSU notices (gov-notices agent). |
| Dhanlaxmi Bank | bank | - | no board |  |  | https://www.dhan.bank.in/careers/ — Static page, no listings. |
| IDBI Bank | bank | - | no board |  |  | https://www.idbi.bank.in/idbi-bank-careers-current-openings.aspx — PDF recruitment ads. |
| Jammu & Kashmir Bank | bank | - | no board |  |  | https://www.jkb.bank.in/career — PDF recruitment notices. |
| Karnataka Bank | bank | - | no board |  |  | https://www.karnatakabank.bank.in/careers — Drupal notices + mailto. |
| Punjab National Bank | bank | - | no board |  |  | https://www.pnb.bank.in/Recruitments.aspx — PSU notices (gov-notices agent). |
| Saraswat Bank | bank | - | no board |  |  | https://www.saraswat.bank.in/career_workwithus.aspx?id=Work-With-Us — Static page, no listings. |
| State Bank of India | bank | - | no board |  |  | https://sbi.bank.in/web/careers — PSU notices (gov-notices agent). |
| Tamilnad Mercantile Bank | bank | tmbdigital | no board |  |  | https://www.tmb.bank.in/careers — In-house portal of PDF advertisements + per-post registration. |
| Union Bank of India | bank | - | no board |  |  | https://www.unionbankofindia.bank.in/en/listing/recruitment — PSU notices (gov-notices agent). |
| JM Financial | broker | - | no board |  |  | https://www.jmfl.com/careers/career-space — Login-only in-house HRMS candidate portal. |
| Nuvama Wealth | broker | - | no board |  |  | https://www.nuvama.com/careers/ — Links only to LinkedIn jobs. |
| Airpay | fintech | - | no board |  |  | https://www.airpay.co.in/ — No careers page (/careers 404). |
| Akudo | fintech | - | no board |  |  | https://akudo.in/ — Site unreachable. |
| Arya.ag | fintech | - | no board |  |  | https://www.arya.ag/career — CV upload form only. |
| Aspora | fintech | - | no board |  |  | https://aspora.notion.site/Careers-at-Aspora-2c41ab62faf580d782c9db3e06ccb605 — Notion culture page only. |
| BillDesk | fintech | - | no board |  |  | https://www.billdesk.com/web/careers — No listings; email careers@billdesk.com. |
| CASHe | fintech | - | no board |  |  | https://www.cashe.co.in/careers/ — Careers 404. |
| Digio | fintech | - | no board |  |  | https://www.digio.in/careers — No jobs on site; LinkedIn/Cutshort only. |
| EnKash | fintech | - | no board |  |  | https://www.enkash.com/careers — No listings. |
| Fintso | fintech | - | no board |  |  | https://www.fintso.com/ — No careers page. |
| Freo | fintech | - | no board |  |  | https://freo.money/careers/ — Framer site, Tally CV form only. |
| Ftcash | fintech | - | no board |  |  | https://www.ftcash.com/ — No careers page. |
| Infibeam Avenues (AvenuesAI) | fintech | - | no board |  |  | https://avenuesai.com/career-opportunities — Generic text, no listings. |
| Junio | fintech | - | no board |  |  | https://www.junio.in/ — No careers page. |
| Kiwi | fintech | - | no board |  |  | https://gokiwi.in/ — No careers page. |
| Mswipe | fintech | - | no board |  |  | https://www.mswipe.com/careers — Open-positions link 404s. |
| Muvin | fintech | - | no board |  |  | https://www.muvin.in/ — Site shut down. |
| Paisabazaar | fintech | - | no board |  |  | https://www.paisabazaar.com/careers — mailto only. |
| PayNearby | fintech | - | no board |  |  | https://paynearby.in/careers-learning/ — Links only LinkedIn. |
| Prosperr | fintech | - | no board |  |  | https://www.prosperr.io/ — No careers page. |
| Rupifi | fintech | - | no board |  |  | https://www.rupifi.com/careers — No listings. |
| Scapia | fintech | - | no board |  |  | https://www.scapia.cards/ — No careers page. |
| Simpl | fintech | - | no board |  |  | https://getsimpl.com/ — Careers 404, site parked. |
| Skydo | fintech | - | no board |  |  | https://www.skydo.com/ — No careers page. |
| Super.money | fintech | - | no board |  |  | https://super.money/ — No careers page (Flipkart group). |
| True Balance | fintech | - | no board |  |  | https://www.truebalance.io/careers — LinkedIn only. |
| Aptus Value Housing Finance | hfc | - | no board |  |  | https://www.aptusindia.com/career/ — WordPress apply forms + Google Form; no listing. |
| Bajaj Housing Finance | hfc | - | no board |  |  | https://www.bajajhousingfinance.in/ — No careers page linked (404s); likely recruits via Bajaj Finserv tenant (already present). |
| Hero Housing Finance | hfc | - | no board |  |  | https://www.herohousingfinance.com/ — React SPA career form only. |
| ICICI Home Finance | hfc | - | no board |  |  | https://www.icicihfc.com/en/about-us/careers — CV form only. |
| LIC Housing Finance | hfc | - | no board |  |  | https://www.lichousing.com/careers — Placeholder tab + resume form only. |
| Mahindra Home Finance | hfc | - | no board |  |  | https://www.mahindrahomefinance.com/careers/current-job-openings/ — Openings page lists 0, email CVs. |
| Ageas Federal Life Insurance | insurance | darwinbox | no board |  |  | https://www.ageasfederal.com/careers — Site links a Darwinbox STAGING host; production tenant not linked, not guessed. |
| Agriculture Insurance Company of India | insurance | - | no board |  |  | https://www.aicofindia.com/career — PSU notices (gov agent). |
| Bharti Life Insurance | insurance | - | no board |  |  | https://www.bhartiaxa.com/careers/for-employees — Apply links go to LinkedIn. |
| Bimaplan | insurance | - | no board |  |  | https://bimaplan.co/home — No careers page. |
| Coverfox | insurance | - | no board |  |  | https://www.coverfox.com/careers/ — Contact form + email + static JD PDF. |
| ECGC | insurance | - | no board |  |  | https://main.ecgc.in/career-opportunities/ — PSU PDF notices (gov agent). |
| GIC Re | insurance | - | no board |  |  | https://www.gicre.in/en/people-resources/career-en — PSU PDF notices (gov agent). |
| HDFC ERGO | insurance | - | no board |  |  | https://www.hdfcergo.com/career/career-path — Next.js career-path page, no listings or ATS. |
| IFFCO Tokio General Insurance | insurance | - | no board |  |  | https://www.iffcotokio.co.in/about-us/careers — CV submission form only. |
| LIC | insurance | - | no board |  |  | https://licindia.in/careers — Liferay portlet of recruitment notices (PDF style); covered by gov-notices agent. |
| Magma General Insurance | insurance | - | no board |  |  | https://www.magmainsurance.com/web/magmainsurance/more/career — Registration + CV form only. |
| New India Assurance | insurance | - | no board |  |  | https://www.newindia.co.in/recruitment/list — PSU PDF notices (gov agent). |
| PolicyBazaar (PB Fintech) | insurance | - | no board |  |  | https://www.policybazaar.com/careers/ — Static page with resume-upload form only; no job list, no ATS host. |
| SBI General Insurance | insurance | - | no board |  |  | https://www.sbigeneral.in/career — Upload-resume form only. |
| Zuno General Insurance | insurance | - | no board |  |  | https://www.hizuno.com/career — mailto careers@hizuno.com only. |
| BSE | market-infra | - | no board |  |  | https://www.bseindia.com/static/about/careers — Angular 'Positions Vacant' notices (PDF-style). |
| CDSL | market-infra | - | no board |  |  | No careers page; historic email-CV notices. |
| NSDL | market-infra | - | no board |  |  | https://nsdl.com/careers — Drupal page, no openings. |
| NSE | market-infra | - | no board |  |  | https://www.nseindia.com/static/careers-at-nse/jobs — Static page: 'no active vacancies', email resumes. |
| Protean eGov Technologies | market-infra | - | no board |  |  | https://www.proteantech.in/ — No careers page. |
| Belstar Microfinance | mfi | - | no board |  |  | https://www.belstar.in/careers — No openings. |
| Satin Creditcare | mfi | - | no board |  |  | https://satincreditcare.com/careers/ — General application form only. |
| Five Star Business Finance | nbfc | - | no board |  |  | https://fivestargroup.in/careers/ — Culture page + contact form only. |
| InCred | nbfc | - | no board |  |  | https://incred.com/Career-Page/ — Email CVs only. |
| Kotak Mahindra Prime | nbfc | oracle | no board |  |  | https://www.primeloans.kotak.com/ — No careers link; likely via Kotak group Oracle board (present). |
| Protium Finance | nbfc | - | no board |  |  | https://protium.co.in/ — LinkedIn only. |
| Religare Enterprises | nbfc | - | no board |  |  | https://www.religare.com/value-proposition — In-house ASP.NET candidate portal, login-gated. |
| UGRO Capital | nbfc | - | no board |  |  | https://www.ugrocapital.com/ — No careers page; LinkedIn + email only. |
| Vivifi (FlexPay) | nbfc | - | no board |  |  | https://www.vivifin.com/careers.php — Culture text only. |
| India Post Payments Bank | payments-bank | - | no board |  |  | https://www.ippbonline.com/web/ippb/current-openings — Govt recruitment notices. |
| NSDL Payments Bank | payments-bank | - | no board |  |  | https://nsdlpayments.bank.in/career.php — Info page + LinkedIn link. |
| India Ratings and Research | rating | - | no board |  |  | https://www.indiaratings.co.in/careers — Resume-upload modal only. |
| Capital Small Finance Bank | sfb | - | no board |  |  | https://www.capital.bank.in/careers — Static text + resume form. |
| Jana Small Finance Bank | sfb | - | no board |  |  | https://www.jana.bank.in/about-us/careers-hm/ — Current-openings button commented out; info page only. |
| ASK Investment Managers | amc | - | no (unresolved) |  |  | https://www.askfinancials.com/ask-group/careers — Angular SPA, no openings or ATS found. |
| ICICI Prudential AMC | amc | - | no (unresolved) |  |  | No careers route found in SPA; /careers 404. |
| Mahindra Manulife Mutual Fund | amc | - | no (unresolved) |  |  | https://www.mahindramanulife.com/careers — Vite SPA, no openings or ATS found. |
| Kuvera | fintech | - | no (unresolved) |  |  | https://kuvera.in/careers — SPA shell, nothing found (now part of CRED). |
| Progcap | fintech | - | no (unresolved) |  |  | https://www.progcap.com/open-positions — Vite SPA renders nothing; no ATS refs. |
| Bajaj Life Insurance | insurance | - | no (unresolved) |  |  | https://www.bajajlifeinsurance.com/ — /careers 404; no careers link on homepage, only become-an-agent. |
| CAMS | market-infra | - | no (unresolved) |  |  | https://www.camsonline.com/careers — Gated Angular SPA; source not inspectable. |
| Annapurna Finance | mfi | - | no (unresolved) |  |  | https://annapurnafinance.in/careers — Unreachable (connect/cert errors). |
| Eduvanz | nbfc | - | no (unresolved) |  |  | https://eduvanz.com/career — /career returns 500. |
| Airtel Payments Bank | payments-bank | - | no (unresolved) |  |  | https://www.airtelpayments.bank.in/ — No careers link; /careers 404; probably Airtel group careers. |
| Jio Payments Bank | payments-bank | - | no (unresolved) |  |  | https://www.jiopayments.bank.in/ — CMS career components but no reachable careers page. |
