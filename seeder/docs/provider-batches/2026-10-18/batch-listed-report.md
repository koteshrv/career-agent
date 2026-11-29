# Listed Indian tech companies (NSE/BSE): coverage batch

Universe: 165 companies, built from the Nifty IT, Nifty India Digital and Nifty MidSmall IT & Telecom constituent CSVs (niftyindices.com), the Nifty Total Market IT/Telecom names, the BSE Information Technology and BSE Teck constituents, and new-age tech IPOs from 2020 to 2026 (Inc42 IPO tracker). Pure media/cinema names in BSE Teck (Zee, Sun TV, PVR Inox, Network18) are left out.

Status counts: already covered 66, needs module 35, no board 30, added now 25, blocked 8, out of scope 1

New entries: `batch-listed-entries.json` (25). Each was checked with one live `node sources/bridge.mjs` run. India counts match "India" or an Indian city name in the location, never a bare "IN". Dedup was re-run against providers.json and every parallel batch's `batch-*-entries.json` just before this file was written.

## 1. Universe

| Company | Index / IPO year | Status | Jobs (total / India) | Notes |
|---|---|---|---|---|
| Tata Consultancy Services | Nifty IT | already covered |  | providers.json: TCS (tcs) |
| Infosys | Nifty IT | already covered |  | providers.json: Infosys (infosys) |
| HCLTech | Nifty IT | already covered |  | providers.json: HCLTech (successfactors) |
| Wipro | Nifty IT | already covered |  | providers.json: Wipro (successfactors) |
| Tech Mahindra | Nifty IT | already covered |  | providers.json: Tech Mahindra (tech-mahindra) |
| LTIMindtree (LTM) | Nifty IT | already covered |  | providers.json: LTIMindtree (ripplehire) |
| Persistent Systems | Nifty IT | already covered |  | providers.json: Persistent Systems (zwayam) |
| Coforge | Nifty IT | already covered |  | providers.json: Coforge (zwayam) |
| Mphasis | Nifty IT | already covered |  | providers.json: Mphasis (ripplehire) |
| Oracle Financial Services Software | Nifty IT | already covered |  | providers.json: Oracle (oraclecloud; OFSS roles post on Oracle's board, entry is global not India-scoped) |
| Affle 3i | Nifty India Digital | already covered |  | providers.json: Affle (darwinbox) |
| BLS International | Nifty India Digital | needs module |  | https://www.blsinternational.com/job-view / Custom server-rendered PHP page job-view: cards with .apply-btn data-title/data-location/data-experience attributes, modal, detail at /job/<encryptedId>, plus generic Apply-with-us email form. 0 job cards rendered at test time. No ATS. |
| Bharti Airtel | Nifty India Digital | already covered |  | providers.json: Bharti Airtel (darwinbox) |
| Bharti Hexacom | Nifty India Digital | already covered |  | bhartihexacom.in has no careers link (investor microsite, links airtel.in). Hiring is via parent Airtel: providers.json: Bharti Airtel (darwinbox). |
| Birlasoft | Nifty India Digital | already covered |  | providers.json: Birlasoft (successfactors) |
| Black Box | Nifty India Digital | added now | 93 / 92 | https://www.blackbox.com/global-careers/overview / Unscoped board 255 total; India facet 93 |
| Brainbees Solutions (FirstCry) | Nifty India Digital; IPO 2024 | needs module |  | Custom in-house board: jQuery page posts form data {page,pageSize,department,location,title,minexp,maxexp} to https://www.firstcry.com/careers/offers/getjobs (JSON array: id,title,department,location), detail at /careers/all-jobs/<dept>/<title>/<id>. Akamai-fronted (plain probe timed out once, curl w/ UA ok). No ATS. |
| CarTrade Tech | Nifty India Digital; IPO 2021 | needs module |  | https://careers.olx.in/join-us/ / cartradetech.com has no careers link. OLX India (careers.olx.in/join-us) links Qandle HRMS board https://olx-in.qandle.com/#/jobs (AngularJS; GET JSON https://olx-in.qandle.com/recruitment-frontend/open-jobs; ~20+ India roles live). CarWale /career/ is server-rendered HTML with inline JDs + recruitment@carwale.com. No qandle module. |
| Cyient | Nifty India Digital | already covered |  | providers.json: Cyient (zwayam) |
| Eternal (Zomato) | Nifty India Digital; IPO 2021 | no board |  | eternal.com/careers (zomato.com/careers redirects) lists no roles: hiring copy plus hr@eternal.com only; no ATS link or jobs XHR |
| Blinkit (Eternal) | Eternal subsidiary | blocked |  | blinkit.com/careers: Cloudflare challenge (403 'Just a moment') |
| FSN E-Commerce (Nykaa) | Nifty India Digital; IPO 2021 | added now | 0 / 0 | https://careers.nykaa.com / careers.nykaa.com is a Skima (CNAME) site; 0 open at test time (page says no postings). www.nykaa.com returns 403 to plain GET so could not confirm the homepage link. |
| Fractal Analytics | Nifty India Digital; IPO 2026 | already covered |  | providers.json: Fractal (workday) |
| Hexaware Technologies | Nifty India Digital; IPO 2025 | already covered |  | providers.json: Hexaware Technologies (oraclecloud) |
| ITI Ltd | Nifty India Digital | no board |  | https://www.itiltd.in/careers.php?lan=en / PSU; careers.php is a server-rendered table of recruitment advertisement / selection-list PDFs (Careers/2025/*.pdf). No job board; would need a PDF-notice module. |
| IndiaMART InterMESH | Nifty India Digital | already covered |  | providers.json: IndiaMART (klimb) |
| IRCTC | Nifty India Digital | no board |  | https://www.irctc.com/new-openings.php / PSU; new-openings.php is server-rendered list of vacancy notification PDFs (assets/images/*.pdf). No job board; PDF-notice shape. |
| Info Edge (Naukri) | Nifty India Digital | already covered |  | providers.json: Info Edge (zwayam) |
| Intellect Design Arena | Nifty India Digital | needs module |  | https://www.intellectdesign.com/careers/ / Careers page links Adrenalin eSystems CandidateMAX portal https://cloud.myadrenalin.com/CandidateMAX/#/?CompanyID=INTELLECT (Angular SPA; POST JSON APIs CPVacancyDetails/GetVacancyInformationWithoutToken, CPLandigPage/GetLandingPage). Showed 0 open jobs at test time. No adrenalin module. |
| Inventurus Knowledge Solutions (IKS) | Nifty India Digital; IPO 2024 | added now | 8 / 8 | https://ikshealth.com/careers/ / Oracle HCM CX linked from careers page; careers page also links recruiting.ultipro.com/SPH1000SPH (US arm), not added |
| KPIT Technologies | Nifty India Digital | already covered |  | providers.json: KPIT (kpit) |
| L&T Technology Services | Nifty India Digital | already covered |  | providers.json: L&T Technology Services (sensehq) |
| Meesho | Nifty India Digital; IPO 2025 | already covered |  | providers.json: Meesho (lever) |
| Netweb Technologies | Nifty India Digital; IPO 2023 | needs module |  | https://www.netwebindia.com/career.php / Server-rendered PHP page career.php listing ~9 roles (AI Engineer, HPC Engineer, PCB Design Engineer...) with Apply For Job modal form; no ATS. |
| One 97 Communications (Paytm) | Nifty India Digital; IPO 2021 | already covered |  | providers.json: Paytm (lever) |
| PB Fintech (Policybazaar) | Nifty India Digital; IPO 2021 | no board |  | https://www.policybazaar.com/careers/ / policybazaar.com/careers is static role-family cards (Relationship Manager, Associate Service Consultant, Careers in Technology...) with an Apply-now form posting to submitformdetails.php; no per-job listings. paisabazaar.com/careers is mailto-only (careers+tech@paisabazaar.com). pbfintech.in has no careers link. |
| PhysicsWallah | Nifty India Digital; IPO 2025 | already covered |  | providers.json: PhysicsWallah (darwinbox) |
| Pine Labs | Nifty India Digital; IPO 2025 | already covered |  | providers.json: Pine Labs (darwinbox) |
| RailTel | Nifty India Digital | no board |  | https://www.railtel.in/careers.html / PSU; careers.html is a server-rendered table of vacancy notices (Vacancy Notice No. 16/2026 etc.) each linking a PDF; recruitment.railtelindia.com application portal did not respond. TLS chain incomplete (needs -k). PDF-notice shape. |
| Sagility | Nifty India Digital; IPO 2024 | added now | 142 / 85 | https://career.sagilityhealth.com/in/en/current-openings / India-only Workday site; non-matching rows use site codes like BLR-Surya-Wave-Building, so all 142 are India in practice |
| Sterlite Technologies (STL) | Nifty India Digital | added now | 96 / 67 | https://stl.tech/life/ / Non-regex rows are Indian plant sites (Shendra, OFC Rakholi, Silvassa) |
| Swiggy | Nifty India Digital; IPO 2024 | already covered |  | providers.json: Swiggy (mynexthire) |
| TBO Tek | Nifty India Digital; IPO 2024 | already covered |  | providers.json: TBO (darwinbox) |
| Tata Communications | Nifty India Digital | added now | 276 / 244 | https://jobs.tatacommunications.com/home / Found via careers link -> Flutter portal; bundle references io.spire2grow.com |
| Tata Elxsi | Nifty India Digital | already covered |  | providers.json: Tata Elxsi (tata-elxsi) |
| Tata Technologies | Nifty India Digital; IPO 2023 | already covered |  | providers.json: Tata Technologies (ripplehire) |
| Tata Teleservices (Maharashtra) | Nifty India Digital | added now | 101 / 101 | https://www.tatatelebusiness.com/careers/ / tatateleservices.com redirects to tatatelebusiness.com |
| Tejas Networks | Nifty India Digital | added now | 18 / 18 | https://www.tejasnetworks.com/careers/ / Oracle HCM linked from careers page |
| Urban Company | Nifty India Digital; IPO 2025 | already covered |  | providers.json: Urban Company (urbancompany) |
| Vodafone Idea | Nifty India Digital | already covered |  | providers.json: Vodafone Idea (successfactors) |
| Zensar Technologies | Nifty India Digital | already covered |  | providers.json: Zensar (oraclecloud) |
| HFCL | Nifty MidSmall IT&Telecom | already covered |  | providers.json: HFCL (darwinbox) |
| Indus Towers | Nifty MidSmall IT&Telecom | no board |  | https://www.industowers.com/careers/ / Careers page links Oracle HCM https://ebig.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX but that host is dead: Akamai 503 Service Unavailable - DNS failure on page and REST API (3 tries over ~10 min). Tenant likely migrated to an OCS host not linked anywhere; did not guess. Retry later / find new pod; entry would be oraclecloud CX (India-only). |
| Amagi Media Labs | Nifty Total Mkt IT; IPO 2026 | already covered |  | providers.json: Amagi (mynexthire) |
| Aurionpro Solutions | BSE IT | blocked |  | https://www.aurionpro.com/careers/ / www.aurionpro.com returns AWS ELB 504 to plain GET (home and /careers/) and 403 Forbidden to headless render; aurionpro.com (no www) has no DNS. Retry later. |
| CE Info Systems (MapmyIndia) | BSE IT; IPO 2021 | needs module |  | https://about.mappls.com/careers/ / server-rendered HTML list of openings on about.mappls.com/careers/ (mapmyindia.com/careers links there); apply via Google Form / hr@mapmyindia.com. No ATS. |
| Capillary Technologies | BSE IT; IPO 2025 | blocked |  | https://www.capillarytech.com/careers/ / Cloudflare 403 'Just a moment' / Turnstile challenge on both plain GET and headless render of www.capillarytech.com (home and /careers/). |
| Datamatics Global Services | BSE IT | needs module |  | https://www.datamatics.com/human-resources/job-openings / HubSpot CMS server-rendered page, jobs inline in city tabs (Mumbai/Bengaluru/Gurugram/Nashik/USA/UK), full JD text in page; no ATS link. |
| E2E Networks | Nifty Total Mkt IT | needs module |  | Next.js custom site; clean JSON feed at https://www.e2enetworks.com/careers/jobs.json ({jobs:[{slug,title,location,experience,url}]}, 9 jobs, Delhi NCR/Chennai etc). Trivial module. |
| GNG Electronics | BSE IT; IPO 2025 | needs module |  | https://www.electronicsbazaar.com/careers / Magento CMS page with job openings + JDs inline (static HTML), apply by email. Cloudflare blocks headless render but plain GET returns 200. |
| Happiest Minds | BSE IT; IPO 2020 | already covered |  | providers.json: Happiest Minds (zwayam) |
| LatentView Analytics | BSE IT; IPO 2021 | already covered |  | providers.json: LatentView Analytics (darwinbox) |
| Mastek | BSE IT | already covered |  | providers.json: Mastek (successfactors) |
| Newgen Software | BSE IT | needs module |  | https://newgensoft.com/company/careers/ / careers page links to in-house ASP.NET WebForms portal https://omnirecruit.newgen.co.in/IShareReferral/CareerPortal.aspx (their OmniRecruit product); server-rendered list, 16 records, mostly India (Noida/Mumbai/Chennai/Bangalore). No supported ATS. |
| RateGain | BSE IT; IPO 2021 | added now | 20 / 13 | https://rategain.com/careers/ / darwinbox.com (not .in) tenant linked from rategain.com/careers; titles verified RateGain. Unrelated to providers.json 'Gain' recruitee. |
| Route Mobile | Nifty Total Mkt IT; IPO 2020 | already covered |  | providers.json: Route Mobile (phenom) |
| Sonata Software | BSE IT | already covered |  | providers.json: Sonata Software (darwinbox) |
| Tanla Platforms | BSE IT | already covered |  | providers.json: Tanla Platforms (tanla) |
| Zaggle Prepaid Ocean Services | BSE IT; IPO 2023 | no board |  | https://www.zaggle.in/careers / Next.js careers page; each listed role links out to LinkedIn job posts (linkedin.com/jobs/view/...), no ATS. |
| 63 Moons Technologies | BSE IT | needs module |  | https://www.63moons.com/careers/current-openings.aspx / ASP.NET WebForms GridView (gvCurrentOpening) server-rendered, 3 pages via __doPostBack paging; apply via postback form. Mumbai. |
| ASM Technologies | BSE IT | needs module |  | https://asmltd.com/current-openings/ / WordPress site, server-rendered paginated list (?paged=N) of job posts at /jobs/<slug>/ (CAE, C++, DevOps etc), no ATS. |
| Accelya Solutions | BSE IT | added now | 9 / 9 | https://w3.accelya.com/careers/ / Workday wd103 'Careers' site linked from company careers page; 12 global, 9 India after facet. |
| Allied Digital Services | BSE IT | added now | 0 / 0 | https://www.allieddigital.net/careers/ / PeopleStrong tenant linked from their careers page and branded 'Careers At Allied Digital'; 0 open at test time. |
| BLS E-Services | BSE IT; IPO 2024 | no board |  | blseservices.com (Next.js) has no careers/jobs page in nav or sitemap.xml; /careers 404. Social links only. |
| Ceinsys Tech | BSE IT | needs module |  | https://cstech.ai/careers/ / ceinsys.com (expired cert) links careers to cstech.ai/careers/ (rebrand CS Tech Ai); server-rendered static HTML 'Current Openings' with full JDs (govt GIS/PMAY project roles, e.g. Bhopal), apply via careers@cstech.ai. mod_security rejects short UAs. |
| Control Print | BSE IT | needs module |  | https://controlprint.com/careers/ / WordPress page, server-rendered 'Current Vacancies' table (Position/Location/Contract/Brand) with Read More links to /careers/<slug>/; ~11 roles, mostly sales/service, India multi-location. |
| D-Link India | BSE IT | no board |  | dlink.co.in redirects to global dlink.com/in/en; no careers link there (about page title mentions Careers but no content/link), investors.dlink.co.in has none; dlink.co.in/careers 404. |
| Digitide Solutions | BSE IT | added now | 1913 / 1913 | https://www.digitide.com/careers/ / Oracle HCM CX_1 linked from careers page; all India (BPM/CX ops + IT roles). High volume (1.9k), mostly frontline BPO roles. Tenant may be shared heritage with Quess (not in providers.json). |
| Dynacons Systems | BSE IT | needs module |  | https://careers.dynacons.com/ / WordPress careers subsite, job CPT at /jobs/ and /jobs/<slug>/ (4 roles: Oracle DBA, network admin, etc), server-rendered; apply via hr@dynacons.com / submit-resume form. Mumbai. |
| Excelsoft Technologies | BSE IT; IPO 2025 | added now | 11 / 11 | https://www.excelsoftcorp.com/career/ / Zoho Recruit embed found on company career page. |
| Expleo Solutions | BSE IT | blocked |  | https://expleo.com/global/en/careers/ / expleo.com behind Sucuri/GoDaddy firewall: plain GET gets 307 JS challenge, headless render gets Sucuri 502 origin timeout; www.expleo.com 502. Retry later (unrelated to providers.json 'Pleo'). |
| Genesys International | BSE IT | needs module |  | https://www.igenesys.com/career-page-1 / 'Apply now' short link hr-1.in/d42b7f -> HROne portal career.hrone.cloud/career-portal?...&dc=genesys; SPA backed by JSON API POST gateway.app.hrone.cloud/api/external/public/referral/CareerPosition/Details (+ CareerPortal/<rqt>/<cc>). No HROne module. Listing looked empty at render time. |
| IRIS RegTech Solutions | BSE IT | added now | 37 / 35 | https://irisregtech.com/about-us/careers/current-openings/ / Keka tenant irsl embedded on company current-openings page (embedjobs js); titles fit. |
| InfoBeans Technologies | BSE IT | needs module |  | https://infobeans.ai/careers/ / infobeans.com -> infobeans.ai; WordPress (LiteSpeed) server-rendered #cr-openings list linking to /careers/<code> job pages (e.g. Oracle-AIL-2026-10-2305); no ATS link or XHR. |
| Innovana Thinklabs | BSE IT | needs module |  | https://www.innovanathinklabs.com/careers / Custom SPA; JSON API GET https://api.innovanathinklabs.com/api/getAllJobsList (array of {id,job_title,job_desc HTML,...}); Jaipur-based; NSE SME |
| iValue Infosolutions | BSE IT; IPO 2025 | blocked |  | https://ivaluegroup.com/en-in/careers/working-at-ivalue/ / ivaluegroup.com careers pages behind Imperva/Incapsula hCaptcha challenge in headless render |
| Kellton Tech | BSE IT | needs module |  | https://www.kellton.com/job-list / Custom Drupal server-rendered job list on kellton.com/job-list (linked from /life-at-kellton); showed Zero Opening at test time; no ATS link |
| Ksolves India | BSE IT | needs module |  | https://www.ksolves.com/careers / WordPress careers page, server-rendered job list with careers-form?jobid=N&jobtitle=... apply links (Contact Form 7); no ATS |
| Magellanic Cloud | BSE IT | no board |  | https://magellanic-cloud.com/careers/ / WordPress careers page with Typeform/MetForm application form only; no listings; careers page not linked from home nav text check |
| Mindteck | BSE IT | needs module |  | https://careers.mindteck.com/job-search / Custom Next.js careers site (linked from mindteck.com); JSON API GET https://careers.mindteck.com/api/public/job/getall-active?page=1&pageSize=6 (+ /api/public/main-location/getall); India/Singapore/Malaysia/ME/Europe; US jobs on separate link |
| MosChip Technologies | BSE IT | added now | 36 / 32 | https://moschip.com/careers/current-openings/ / keka embed seen in XHR on own careers page |
| NELCO | BSE IT | no board |  | nelco.in has no careers link anywhere in nav/footer; /careers* 404; hiring via LinkedIn only (linkedin.com/company/nelco-ltd) |
| NINtec Systems | BSE IT | no board |  | nintecsystems.com (Next.js) has no careers/jobs link; /careers 404; LinkedIn only |
| Network People Services (NPST) | BSE IT | no board |  | https://www.npstx.com/npst-career/ / WordPress Current Openings page is a Contact Form 7 apply form; roles exist only as dropdown options (Full Stack/Java Dev, BA, etc.; Bangalore/Mumbai/Noida/Pune), no job listings/JDs |
| Nucleus Software | BSE IT | added now | 17 / 8 | https://www.nucleussoftware.com/careers/ / Zoho Recruit link on own careers page; unrelated to providers.json NucleusTeq |
| Onward Technologies | BSE IT | needs module |  | https://www.onwardgroup.com/careers.php / Server-rendered HTML table of designations (#current) on careers.php, apply by email careers@onwardgroup.com; listed roles are US-focused (visa sponsorship) |
| Orient Technologies | BSE IT; IPO 2024 | needs module |  | https://www.orientindia.in/careers / Webflow CMS, server-rendered: list at https://www.orientindia.in/all-jobs, detail pages /jobs-cms/<slug>, apply via /apply-for-job form; Mumbai roles. (orientindia.com is NOT theirs - dead CF domain) |
| Protean eGov Technologies | BSE IT; IPO 2023 | needs module |  | https://www.proteantech.in/lifeatprotean/ / Next.js page fed by Drupal JSON API GET https://scms.proteantech.in/api/frontend/json_data/lifeatprotean_openings/none/none/ -> ["5"].data.openingData[].openings {Position, PositionLocation, postedonDate, Specification HTML}; ~all India (Mumbai/Pune/Delhi/Bangalore) |
| Quick Heal Technologies | BSE IT | already covered |  | providers.json: Quick Heal Technologies (darwinbox) |
| R Systems International | BSE IT | blocked |  | www.rsystems.com returns CloudFront 403 Request blocked to both plain HTTP and headless Chromium |
| Ramco Systems | BSE IT | already covered |  | providers.json: Ramco Systems (ramco) |
| Rashi Peripherals | BSE IT; IPO 2024 | no board |  | rptechindia.com has no careers/jobs link in nav/footer; /careers 404; ICT distributor (arguably out of tech-hiring scope) |
| Sasken Technologies | BSE IT | already covered |  | providers.json: Sasken Technologies (hirewand) |
| Silver Touch Technologies | BSE IT | needs module |  | https://www.silvertouch.com/career/ / WordPress, server-rendered HTML table (Job ID STTL nnn / title / skills / location / experience / Apply); Ahmedabad/Delhi etc; no ATS |
| Subex | BSE IT | already covered |  | providers.json: Subex (darwinbox) |
| TVS Electronics | BSE IT | needs module |  | https://www.tvselectronics.in/careers/open-positions / Custom SPA; JSON API GET https://api.tvs-e.in/api/jobs/jobfilter?limit=6 (+ /api/locations/get_all_locations); detail /careers/open-positions/<id>; ~5 India roles (Chennai/Bangalore/Mumbai) |
| Unicommerce eSolutions | BSE IT; IPO 2024 | added now | 2 / 2 | https://unicommerce.com/life-at-unicommerce/ / keka embed script on own careers page |
| VL E-Governance | BSE IT | no board |  | vlegovernance.in is a static investor/corporate site with no careers/jobs link (Vakrangee group company; Vakrangee careers board also dead) |
| Vakrangee | BSE IT | no board |  | https://www.vakrangee.in/careers.html / "View Our Openings" links to /open_position.html which returns nginx 404; /my_job_application.html is an apply form; no ATS |
| Xchanging Solutions | BSE IT | already covered |  | https://dxc.com/ / xchanging.com redirects to dxc.com (DXC subsidiary); covered by providers.json: DXC Technology (workday dxctechnology.wd1 DXCJobs) |
| eMudhra | BSE IT; IPO 2022 | no board |  | https://emudhra.com/en-in/careers / Careers page is culture/testimonials + HubSpot form; no listings or ATS link; LinkedIn only |
| Nazara Technologies | IPO 2021 | no board |  | https://www.nazara.com/careers / nazara.com/careers renders "Page not built ... Only the home page was rebuilt"; no listings or ATS link on site at test time |
| Easy Trip Planners (EaseMyTrip) | IPO 2021 | needs module |  | https://www.easemytrip.com/career.html / Jobs hardcoded as an inline JS array (const jobs=[{title,dept,loc,...}]) in server HTML of career.html, ~10 roles; apply via Google Form / joinus@easemytrip.com. No ATS. |
| Yatra Online | IPO 2023 | blocked |  | https://www.yatra.com/careers / yatra.com times out on plain HTTP and Chromium gets ERR_HTTP2_PROTOCOL_ERROR (Akamai-style bot drop); investors.yatra.com 403. Could not reach careers page. |
| Le Travenues (ixigo) | IPO 2024 | already covered |  | providers.json: Ixigo (smartrecruiters) |
| Just Dial | listed | already covered |  | providers.json: JustDial (justdial) |
| Delhivery | IPO 2022 | already covered |  | providers.json: Delhivery (darwinbox) |
| Honasa Consumer (Mamaearth) | IPO 2023 | already covered |  | providers.json: Mamaearth (darwinbox) - Honasa's brand board |
| Ola Electric | IPO 2024 | already covered |  | https://www.olaelectric.com/careers / olaelectric.com/careers links the SAME TurboHire board as providers.json: Ola (turbohire, orgId e0c1eb37-...), whose page title is ANI Technologies Pvt Ltd; it showed 0 jobs at test time (verify total 0, render Showing 0 Jobs). No separate Ola Electric board linked. Consider renaming/annotating the existing Ola entry as the shared Ola group board. |
| Awfis Space Solutions | IPO 2024 | added now | 6 / 6 | https://www.awfis.com/careers / SURPRISE: keka module parseOrgId fails on this tenant (GUID only appears as /ats/documents/<guid>/orglogo/); needed keka.orgId override. Other keka tenants with this layout may be silently failing. |
| Blackbuck (Zinka Logistics) | IPO 2024 | no board |  | https://www.blackbuck.com/ / Static Webflow site (S3-hosted) with no careers page: /careers returns 502, nav has no careers link, only a Join Now mailto:careers@blackbuck.com. zinka.co.in refuses connections. LinkedIn-only hiring in practice. |
| One MobiKwik Systems | IPO 2024 | already covered |  | providers.json: MobiKwik (darwinbox) |
| OnEMI Technology (Kissht) | IPO 2026 | already covered |  | providers.json: Kissht (darwinbox) |
| CMS Info Systems | IPO 2021 | needs module |  | https://www.cms.com/careers / Careers links careers.ap-1.fountain.com/cms/<brand> -> redirects to careers.rekrutek.ai (Fountain/Rekrutek). JSON API: hire.rekrutek.ai/internal_api/career_site/openings?career_site[account_slug]=cms&career_site[brand_id]=a9218256-8fbf-40ab-936b-49ff5ff7c900&page=1 (also /positions). India field-service roles. No module. |
| Billionbrains Garage Ventures (Groww) | IPO 2025 | already covered |  | providers.json: Groww (greenhouse) |
| Lenskart Solutions | IPO 2025 | already covered |  | providers.json: Lenskart (ainterviews) |
| Ather Energy | IPO 2025 | already covered |  | providers.json: Ather Energy (darwinbox) |
| Shadowfax Technologies | IPO 2026 | needs module |  | https://www.shadowfax.in/careers / Next.js careers page fed by custom JSON API GET https://website-backend.shadowfax.in/api/shadowfax/careers/listofopenings (returned totalRecords 0, page shows Error loading jobs). No ATS. |
| Wakefit Innovations | IPO 2025 | already covered |  | providers.json: Wakefit (darwinbox) |
| WeWork India | IPO 2025 | added now | 55 / 55 | https://wework.co.in/careers/ / Kula board linked from wework.co.in/careers. Not a tech company strictly (flex office), domain tech. |
| Tracxn Technologies | IPO 2022 | needs module |  | https://w.tracxn.com/careers / Custom server-rendered HTML list at w.tracxn.com/careers, 27 roles linking /career/<slug> detail pages. No ATS. |
| ideaForge Technology | IPO 2023 | needs module |  | https://ideaforgetech.com/career / Careers page links Webbtree board https://app.webbtree.com/company/ideaforge/jobs (Angular SSR with transfer-state JSON of jobs, jobdetail/<uuid> links). No webbtree module. |
| Computer Age Management Services (CAMS) | IPO 2020 | no board |  | https://www.camsonline.com/about-cams/careers / Careers page is values text only plus LinkedIn (linkedin.com/company/camsrta). No listings. |
| KFin Technologies | IPO 2022 | added now | 10 / 10 | https://careers.kfintech.com/ / PeopleStrong tenant linked from careers.kfintech.com. |
| CDSL | Nifty Total Mkt (fintech infra) | needs module |  | https://www.cdslindia.com/Main/careers.html / Server-rendered static HTML accordion of Positions Vacant (e.g. MD & CEO, Mumbai) with apply via careers@cdslindia.com. No ATS; very low volume. |
| Kaynes Technology | IPO 2022 | no board |  | kaynestechnology.co.in has only Home/Team/Investors/Contact plus a recruitment-fraud notice; /careers 404s. kaynes.com 500. No careers listings found. |
| Dixon Technologies | listed (EMS) | already covered |  | providers.json: Dixon Technologies (darwinbox) |
| Syrma SGS Technology | IPO 2022 | needs module |  | https://syrmasgs.com/job-listing/ / WordPress job-listing page with /jobs/<slug>/ custom post type (~8 roles, Manesar/Chennai etc). Possibly WP REST. No ATS. |
| Avalon Technologies | IPO 2023 | no board |  | https://www.avalontec.com/careers/ / Careers page is a Post-your-Resume Contact Form 7 upload (Chennai/Bangalore/Atlanta/Fremont), no listings. |
| Cyient DLM | IPO 2023 | added now | 57 / 57 | https://www.cyientdlm.com/ / Own Zoho Recruit board, distinct from parent Cyient (zwayam) in providers.json. |
| eClerx Services | listed | added now | 304 / 304 | https://eclerx.com/careers/job-portal/ / Oracle HCM tenant fa-ewji-saasfaprod1 linked from eclerx.com job portal; India locationId from the tenant LOCATIONS facet. |
| Firstsource Solutions | listed | already covered |  | providers.json: Firstsource (successfactors) |
| Allsec Technologies | listed | no board |  | https://www.alldigitech.com/career/ / Allsec rebranded Alldigi Tech; allsectech.com/careers redirects to alldigitech.com/career which has only a Google Form, careers@alldigitech.com and LinkedIn. No listings. |
| Saksoft | listed | blocked |  | https://www.saksoft.com/careers/ / saksoft.com serves a Sucuri CloudProxy JS challenge (307 You are being redirected) and its TLS chain fails verification (Chromium ERR_CERT_AUTHORITY_INVALID). Careers page unreachable. |
| Hinduja Global Solutions | listed | added now | 0 / 0 | https://www.joinhgs.com/in/en / SF RMK tenant careers.joinhgs.com linked from joinhgs.com India careers (brand India). India brand had 0 open at test time; unscoped root returns 68 non-India jobs (locations blank in module output), so tenant/module works. |
| Sify Technologies | listed (Nasdaq; Sify Infinit Spaces) | needs module |  | https://sifycareer.tallite.com/jobs / sifytechnologies.com/careers redirects to Tallite ATS portal (23 jobs at test time, India). JSON API: POST https://sify.tallite.com/api_sify/icrweb/home/tallite_career_portal_job_list?lngId=1&sellerShortCode=SIF. No tallite module. |
| OnMobile Global | listed | no board |  | https://www.onmobile.com/career / Current Openings section has region/expertise dropdowns but no listings in HTML or XHR; asks to email talentsearch@onmobile.com. LinkedIn only. |
| 3i Infotech | listed | already covered |  | providers.json: 3i Infotech (peoplestrong) |
| Shiprocket | IPO 2026 | already covered |  | providers.json: Shiprocket (shiprocket) |
| Moneyview | IPO 2026 | already covered |  | providers.json: Moneyview (darwinbox) |
| Turtlemint | IPO 2026 | already covered |  | providers.json: Turtlemint (smartrecruiters) |
| RentoMojo | IPO 2026 | already covered |  | providers.json: RentoMojo (pyjamahr) |
| AceVector (Snapdeal) | IPO 2026 | no board |  | acevector.com (Wix) has no careers link, only LinkedIn; snapdeal.com has no careers link and /page/careers redirects to deals. Unicommerce (also AceVector group) is separately listed - not checked here. |
| ESDS Software Solution | IPO 2026 | needs module |  | https://www.esds.co.in/careers/ / WordPress Simple Job Board plugin at esds.co.in/esds-peoples/careers/ with /career-details/<id> detail pages (server-rendered HTML). Nashik/Mumbai. No ATS. |
| SEDEMAC Mechatronics | IPO 2026 | no board |  | https://www.sedemac.com/careers/why-us / Careers page says for openings visit LinkedIn (linkedin.com/company/sedemac-mechatronics/jobs) or email careers@sedemac.com. LinkedIn-only. |
| Ventive Hospitality | IPO 2024 (hospitality) | out of scope |  | Hospitality (hotels/JW Marriott Pune, Maldives resorts), not tech; confirmed via ventivehospitality.com. Skipped. |
| Seshaasai Technologies | IPO 2025 | no board |  | seshaasai.com has no careers link anywhere in nav/footer; /careers and /career 404. LinkedIn only. |
| Quadrant Future Tek | IPO 2025 | no board |  | quadrantfuturetek.com nav has no careers link; /careers 404. No board found. |
| Smartworks Coworking | IPO 2025 | no board |  | https://www.smartworksoffice.com/careers/ / Next.js careers page with a We are Hiring section: resume by email only (Cloudflare-obfuscated address). /careers/smartworks-latest-jobs-opening 308-redirects back to /careers/. No listings. |
| IndiQube Spaces | IPO 2025 | no board |  | https://indiqube.com/careers/ / WordPress careers page: Open Positions heading is empty, CV-upload form + hiring@indiqube.com only. www.indiqube.com has a hostname-mismatch TLS cert (apex works). |
| Angel One | IPO 2020 | already covered |  | providers.json: Angel One (mynexthire) |
| Redington | listed (IT distribution) | added now | 13 / 13 | https://redingtongroup.com/careers/ / Careers page (WP admin-ajax get_jobs) mirrors Darwinbox jobs; jobDetails links confirm tenant |
| Zen Technologies | listed | added now | 23 / 23 | https://zentechnologies.com/careers / careers page 302s to Zoho Recruit |
| Honeywell Automation India | listed | already covered |  | providers.json: Honeywell (oraclecloud, locationId-scoped); HAIL roles post on Honeywell's board |
| Cigniti Technologies | listed (Coforge sub) | already covered |  | merged into Coforge: cigniti.com redirects to coforge.com, careers -> careers.coforge.com; providers.json: Coforge (zwayam) |

## 2. Gap list

Companies that are still not covered, grouped by why.

### needs module (35)

- **BLS International**: https://www.blsinternational.com/job-view | Custom server-rendered PHP page job-view: cards with .apply-btn data-title/data-location/data-experience attributes, modal, detail at /job/<encryptedId>, plus generic Apply-with-us email form. 0 job cards rendered at test time. No ATS.
- **Brainbees Solutions (FirstCry)**: Custom in-house board: jQuery page posts form data {page,pageSize,department,location,title,minexp,maxexp} to https://www.firstcry.com/careers/offers/getjobs (JSON array: id,title,department,location), detail at /careers/all-jobs/<dept>/<title>/<id>. Akamai-fronted (plain probe timed out once, curl w/ UA ok). No ATS.
- **CarTrade Tech**: https://careers.olx.in/join-us/ | cartradetech.com has no careers link. OLX India (careers.olx.in/join-us) links Qandle HRMS board https://olx-in.qandle.com/#/jobs (AngularJS; GET JSON https://olx-in.qandle.com/recruitment-frontend/open-jobs; ~20+ India roles live). CarWale /career/ is server-rendered HTML with inline JDs + recruitment@carwale.com. No qandle module.
- **Intellect Design Arena**: https://www.intellectdesign.com/careers/ | Careers page links Adrenalin eSystems CandidateMAX portal https://cloud.myadrenalin.com/CandidateMAX/#/?CompanyID=INTELLECT (Angular SPA; POST JSON APIs CPVacancyDetails/GetVacancyInformationWithoutToken, CPLandigPage/GetLandingPage). Showed 0 open jobs at test time. No adrenalin module.
- **Netweb Technologies**: https://www.netwebindia.com/career.php | Server-rendered PHP page career.php listing ~9 roles (AI Engineer, HPC Engineer, PCB Design Engineer...) with Apply For Job modal form; no ATS.
- **CE Info Systems (MapmyIndia)**: https://about.mappls.com/careers/ | server-rendered HTML list of openings on about.mappls.com/careers/ (mapmyindia.com/careers links there); apply via Google Form / hr@mapmyindia.com. No ATS.
- **Datamatics Global Services**: https://www.datamatics.com/human-resources/job-openings | HubSpot CMS server-rendered page, jobs inline in city tabs (Mumbai/Bengaluru/Gurugram/Nashik/USA/UK), full JD text in page; no ATS link.
- **E2E Networks**: Next.js custom site; clean JSON feed at https://www.e2enetworks.com/careers/jobs.json ({jobs:[{slug,title,location,experience,url}]}, 9 jobs, Delhi NCR/Chennai etc). Trivial module.
- **GNG Electronics**: https://www.electronicsbazaar.com/careers | Magento CMS page with job openings + JDs inline (static HTML), apply by email. Cloudflare blocks headless render but plain GET returns 200.
- **Newgen Software**: https://newgensoft.com/company/careers/ | careers page links to in-house ASP.NET WebForms portal https://omnirecruit.newgen.co.in/IShareReferral/CareerPortal.aspx (their OmniRecruit product); server-rendered list, 16 records, mostly India (Noida/Mumbai/Chennai/Bangalore). No supported ATS.
- **63 Moons Technologies**: https://www.63moons.com/careers/current-openings.aspx | ASP.NET WebForms GridView (gvCurrentOpening) server-rendered, 3 pages via __doPostBack paging; apply via postback form. Mumbai.
- **ASM Technologies**: https://asmltd.com/current-openings/ | WordPress site, server-rendered paginated list (?paged=N) of job posts at /jobs/<slug>/ (CAE, C++, DevOps etc), no ATS.
- **Ceinsys Tech**: https://cstech.ai/careers/ | ceinsys.com (expired cert) links careers to cstech.ai/careers/ (rebrand CS Tech Ai); server-rendered static HTML 'Current Openings' with full JDs (govt GIS/PMAY project roles, e.g. Bhopal), apply via careers@cstech.ai. mod_security rejects short UAs.
- **Control Print**: https://controlprint.com/careers/ | WordPress page, server-rendered 'Current Vacancies' table (Position/Location/Contract/Brand) with Read More links to /careers/<slug>/; ~11 roles, mostly sales/service, India multi-location.
- **Dynacons Systems**: https://careers.dynacons.com/ | WordPress careers subsite, job CPT at /jobs/ and /jobs/<slug>/ (4 roles: Oracle DBA, network admin, etc), server-rendered; apply via hr@dynacons.com / submit-resume form. Mumbai.
- **Genesys International**: https://www.igenesys.com/career-page-1 | 'Apply now' short link hr-1.in/d42b7f -> HROne portal career.hrone.cloud/career-portal?...&dc=genesys; SPA backed by JSON API POST gateway.app.hrone.cloud/api/external/public/referral/CareerPosition/Details (+ CareerPortal/<rqt>/<cc>). No HROne module. Listing looked empty at render time.
- **InfoBeans Technologies**: https://infobeans.ai/careers/ | infobeans.com -> infobeans.ai; WordPress (LiteSpeed) server-rendered #cr-openings list linking to /careers/<code> job pages (e.g. Oracle-AIL-2026-10-2305); no ATS link or XHR.
- **Innovana Thinklabs**: https://www.innovanathinklabs.com/careers | Custom SPA; JSON API GET https://api.innovanathinklabs.com/api/getAllJobsList (array of {id,job_title,job_desc HTML,...}); Jaipur-based; NSE SME
- **Kellton Tech**: https://www.kellton.com/job-list | Custom Drupal server-rendered job list on kellton.com/job-list (linked from /life-at-kellton); showed Zero Opening at test time; no ATS link
- **Ksolves India**: https://www.ksolves.com/careers | WordPress careers page, server-rendered job list with careers-form?jobid=N&jobtitle=... apply links (Contact Form 7); no ATS
- **Mindteck**: https://careers.mindteck.com/job-search | Custom Next.js careers site (linked from mindteck.com); JSON API GET https://careers.mindteck.com/api/public/job/getall-active?page=1&pageSize=6 (+ /api/public/main-location/getall); India/Singapore/Malaysia/ME/Europe; US jobs on separate link
- **Onward Technologies**: https://www.onwardgroup.com/careers.php | Server-rendered HTML table of designations (#current) on careers.php, apply by email careers@onwardgroup.com; listed roles are US-focused (visa sponsorship)
- **Orient Technologies**: https://www.orientindia.in/careers | Webflow CMS, server-rendered: list at https://www.orientindia.in/all-jobs, detail pages /jobs-cms/<slug>, apply via /apply-for-job form; Mumbai roles. (orientindia.com is NOT theirs - dead CF domain)
- **Protean eGov Technologies**: https://www.proteantech.in/lifeatprotean/ | Next.js page fed by Drupal JSON API GET https://scms.proteantech.in/api/frontend/json_data/lifeatprotean_openings/none/none/ -> ["5"].data.openingData[].openings {Position, PositionLocation, postedonDate, Specification HTML}; ~all India (Mumbai/Pune/Delhi/Bangalore)
- **Silver Touch Technologies**: https://www.silvertouch.com/career/ | WordPress, server-rendered HTML table (Job ID STTL nnn / title / skills / location / experience / Apply); Ahmedabad/Delhi etc; no ATS
- **TVS Electronics**: https://www.tvselectronics.in/careers/open-positions | Custom SPA; JSON API GET https://api.tvs-e.in/api/jobs/jobfilter?limit=6 (+ /api/locations/get_all_locations); detail /careers/open-positions/<id>; ~5 India roles (Chennai/Bangalore/Mumbai)
- **Easy Trip Planners (EaseMyTrip)**: https://www.easemytrip.com/career.html | Jobs hardcoded as an inline JS array (const jobs=[{title,dept,loc,...}]) in server HTML of career.html, ~10 roles; apply via Google Form / joinus@easemytrip.com. No ATS.
- **CMS Info Systems**: https://www.cms.com/careers | Careers links careers.ap-1.fountain.com/cms/<brand> -> redirects to careers.rekrutek.ai (Fountain/Rekrutek). JSON API: hire.rekrutek.ai/internal_api/career_site/openings?career_site[account_slug]=cms&career_site[brand_id]=a9218256-8fbf-40ab-936b-49ff5ff7c900&page=1 (also /positions). India field-service roles. No module.
- **Shadowfax Technologies**: https://www.shadowfax.in/careers | Next.js careers page fed by custom JSON API GET https://website-backend.shadowfax.in/api/shadowfax/careers/listofopenings (returned totalRecords 0, page shows Error loading jobs). No ATS.
- **Tracxn Technologies**: https://w.tracxn.com/careers | Custom server-rendered HTML list at w.tracxn.com/careers, 27 roles linking /career/<slug> detail pages. No ATS.
- **ideaForge Technology**: https://ideaforgetech.com/career | Careers page links Webbtree board https://app.webbtree.com/company/ideaforge/jobs (Angular SSR with transfer-state JSON of jobs, jobdetail/<uuid> links). No webbtree module.
- **CDSL**: https://www.cdslindia.com/Main/careers.html | Server-rendered static HTML accordion of Positions Vacant (e.g. MD & CEO, Mumbai) with apply via careers@cdslindia.com. No ATS; very low volume.
- **Syrma SGS Technology**: https://syrmasgs.com/job-listing/ | WordPress job-listing page with /jobs/<slug>/ custom post type (~8 roles, Manesar/Chennai etc). Possibly WP REST. No ATS.
- **Sify Technologies**: https://sifycareer.tallite.com/jobs | sifytechnologies.com/careers redirects to Tallite ATS portal (23 jobs at test time, India). JSON API: POST https://sify.tallite.com/api_sify/icrweb/home/tallite_career_portal_job_list?lngId=1&sellerShortCode=SIF. No tallite module.
- **ESDS Software Solution**: https://www.esds.co.in/careers/ | WordPress Simple Job Board plugin at esds.co.in/esds-peoples/careers/ with /career-details/<id> detail pages (server-rendered HTML). Nashik/Mumbai. No ATS.

### blocked (8)

- **Blinkit (Eternal)**: blinkit.com/careers: Cloudflare challenge (403 'Just a moment')
- **Aurionpro Solutions**: https://www.aurionpro.com/careers/ | www.aurionpro.com returns AWS ELB 504 to plain GET (home and /careers/) and 403 Forbidden to headless render; aurionpro.com (no www) has no DNS. Retry later.
- **Capillary Technologies**: https://www.capillarytech.com/careers/ | Cloudflare 403 'Just a moment' / Turnstile challenge on both plain GET and headless render of www.capillarytech.com (home and /careers/).
- **Expleo Solutions**: https://expleo.com/global/en/careers/ | expleo.com behind Sucuri/GoDaddy firewall: plain GET gets 307 JS challenge, headless render gets Sucuri 502 origin timeout; www.expleo.com 502. Retry later (unrelated to providers.json 'Pleo').
- **iValue Infosolutions**: https://ivaluegroup.com/en-in/careers/working-at-ivalue/ | ivaluegroup.com careers pages behind Imperva/Incapsula hCaptcha challenge in headless render
- **R Systems International**: www.rsystems.com returns CloudFront 403 Request blocked to both plain HTTP and headless Chromium
- **Yatra Online**: https://www.yatra.com/careers | yatra.com times out on plain HTTP and Chromium gets ERR_HTTP2_PROTOCOL_ERROR (Akamai-style bot drop); investors.yatra.com 403. Could not reach careers page.
- **Saksoft**: https://www.saksoft.com/careers/ | saksoft.com serves a Sucuri CloudProxy JS challenge (307 You are being redirected) and its TLS chain fails verification (Chromium ERR_CERT_AUTHORITY_INVALID). Careers page unreachable.

### no board (30)

- **Eternal (Zomato)**: eternal.com/careers (zomato.com/careers redirects) lists no roles: hiring copy plus hr@eternal.com only; no ATS link or jobs XHR
- **ITI Ltd**: https://www.itiltd.in/careers.php?lan=en | PSU; careers.php is a server-rendered table of recruitment advertisement / selection-list PDFs (Careers/2025/*.pdf). No job board; would need a PDF-notice module.
- **IRCTC**: https://www.irctc.com/new-openings.php | PSU; new-openings.php is server-rendered list of vacancy notification PDFs (assets/images/*.pdf). No job board; PDF-notice shape.
- **PB Fintech (Policybazaar)**: https://www.policybazaar.com/careers/ | policybazaar.com/careers is static role-family cards (Relationship Manager, Associate Service Consultant, Careers in Technology...) with an Apply-now form posting to submitformdetails.php; no per-job listings. paisabazaar.com/careers is mailto-only (careers+tech@paisabazaar.com). pbfintech.in has no careers link.
- **RailTel**: https://www.railtel.in/careers.html | PSU; careers.html is a server-rendered table of vacancy notices (Vacancy Notice No. 16/2026 etc.) each linking a PDF; recruitment.railtelindia.com application portal did not respond. TLS chain incomplete (needs -k). PDF-notice shape.
- **Indus Towers**: https://www.industowers.com/careers/ | Careers page links Oracle HCM https://ebig.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX but that host is dead: Akamai 503 Service Unavailable - DNS failure on page and REST API (3 tries over ~10 min). Tenant likely migrated to an OCS host not linked anywhere; did not guess. Retry later / find new pod; entry would be oraclecloud CX (India-only).
- **Zaggle Prepaid Ocean Services**: https://www.zaggle.in/careers | Next.js careers page; each listed role links out to LinkedIn job posts (linkedin.com/jobs/view/...), no ATS.
- **BLS E-Services**: blseservices.com (Next.js) has no careers/jobs page in nav or sitemap.xml; /careers 404. Social links only.
- **D-Link India**: dlink.co.in redirects to global dlink.com/in/en; no careers link there (about page title mentions Careers but no content/link), investors.dlink.co.in has none; dlink.co.in/careers 404.
- **Magellanic Cloud**: https://magellanic-cloud.com/careers/ | WordPress careers page with Typeform/MetForm application form only; no listings; careers page not linked from home nav text check
- **NELCO**: nelco.in has no careers link anywhere in nav/footer; /careers* 404; hiring via LinkedIn only (linkedin.com/company/nelco-ltd)
- **NINtec Systems**: nintecsystems.com (Next.js) has no careers/jobs link; /careers 404; LinkedIn only
- **Network People Services (NPST)**: https://www.npstx.com/npst-career/ | WordPress Current Openings page is a Contact Form 7 apply form; roles exist only as dropdown options (Full Stack/Java Dev, BA, etc.; Bangalore/Mumbai/Noida/Pune), no job listings/JDs
- **Rashi Peripherals**: rptechindia.com has no careers/jobs link in nav/footer; /careers 404; ICT distributor (arguably out of tech-hiring scope)
- **VL E-Governance**: vlegovernance.in is a static investor/corporate site with no careers/jobs link (Vakrangee group company; Vakrangee careers board also dead)
- **Vakrangee**: https://www.vakrangee.in/careers.html | "View Our Openings" links to /open_position.html which returns nginx 404; /my_job_application.html is an apply form; no ATS
- **eMudhra**: https://emudhra.com/en-in/careers | Careers page is culture/testimonials + HubSpot form; no listings or ATS link; LinkedIn only
- **Nazara Technologies**: https://www.nazara.com/careers | nazara.com/careers renders "Page not built ... Only the home page was rebuilt"; no listings or ATS link on site at test time
- **Blackbuck (Zinka Logistics)**: https://www.blackbuck.com/ | Static Webflow site (S3-hosted) with no careers page: /careers returns 502, nav has no careers link, only a Join Now mailto:careers@blackbuck.com. zinka.co.in refuses connections. LinkedIn-only hiring in practice.
- **Computer Age Management Services (CAMS)**: https://www.camsonline.com/about-cams/careers | Careers page is values text only plus LinkedIn (linkedin.com/company/camsrta). No listings.
- **Kaynes Technology**: kaynestechnology.co.in has only Home/Team/Investors/Contact plus a recruitment-fraud notice; /careers 404s. kaynes.com 500. No careers listings found.
- **Avalon Technologies**: https://www.avalontec.com/careers/ | Careers page is a Post-your-Resume Contact Form 7 upload (Chennai/Bangalore/Atlanta/Fremont), no listings.
- **Allsec Technologies**: https://www.alldigitech.com/career/ | Allsec rebranded Alldigi Tech; allsectech.com/careers redirects to alldigitech.com/career which has only a Google Form, careers@alldigitech.com and LinkedIn. No listings.
- **OnMobile Global**: https://www.onmobile.com/career | Current Openings section has region/expertise dropdowns but no listings in HTML or XHR; asks to email talentsearch@onmobile.com. LinkedIn only.
- **AceVector (Snapdeal)**: acevector.com (Wix) has no careers link, only LinkedIn; snapdeal.com has no careers link and /page/careers redirects to deals. Unicommerce (also AceVector group) is separately listed - not checked here.
- **SEDEMAC Mechatronics**: https://www.sedemac.com/careers/why-us | Careers page says for openings visit LinkedIn (linkedin.com/company/sedemac-mechatronics/jobs) or email careers@sedemac.com. LinkedIn-only.
- **Seshaasai Technologies**: seshaasai.com has no careers link anywhere in nav/footer; /careers and /career 404. LinkedIn only.
- **Quadrant Future Tek**: quadrantfuturetek.com nav has no careers link; /careers 404. No board found.
- **Smartworks Coworking**: https://www.smartworksoffice.com/careers/ | Next.js careers page with a We are Hiring section: resume by email only (Cloudflare-obfuscated address). /careers/smartworks-latest-jobs-opening 308-redirects back to /careers/. No listings.
- **IndiQube Spaces**: https://indiqube.com/careers/ | WordPress careers page: Open Positions heading is empty, CV-upload form + hiring@indiqube.com only. www.indiqube.com has a hostname-mismatch TLS cert (apex works).

## 3. Findings for follow-up

- **keka orgId parsing.** `parseOrgId` in `sources/providers/keka.mjs` fails on the Awfis tenant: the page carries the org GUID only under `/ats/documents/<guid>/orglogo/`, never under `/careerportal/`. The Awfis entry works around this by setting `keka.orgId` explicitly. Other keka tenants with the same page layout may be failing silently.
- **The "Ola" entry is a shared board.** Ola Electric's careers page links the same TurboHire orgId as the providers.json "Ola" entry (page title "ANI Technologies Pvt Ltd", 0 jobs at test time). That entry may need renaming or a note.
- **Indus Towers' board host is dead.** Its careers page links Oracle HCM `ebig.fa.us2.oraclecloud.com`, which returned an Akamai 503 DNS failure on three tries. It is recorded as no board; worth retrying.
- **Probably temporary.** Aurionpro (ELB 504) and Expleo (Sucuri 307, then 502) look like outages rather than bot walls; worth retrying.
- **Live tenants with 0 India jobs at test time:** Nykaa (Skima), Allied Digital (PeopleStrong) and HGS (SuccessFactors; 68 non-India jobs without the India filter). Each one is still linked from the company's own site.
- **Lead counts are low because many rows use site codes.** Sagility and STL rows often use site codes or plant names instead of a city (for example BLR-Surya-Wave-Building or Shendra), so the city regex undercounts them. Both boards are India-only in practice.
- **Easiest modules to write.** These all have clean JSON feeds: E2E Networks (`/careers/jobs.json`), Innovana, Mindteck, Protean, TVS Electronics, FirstCry, Shadowfax and Sify (Tallite). Two are also new ATS candidates: HROne (Genesys International) and Fountain/Rekrutek (CMS Info Systems).
- **Renames.** Ceinsys is now CS Tech Ai, Allsec is now Alldigi Tech, and InfoBeans has moved to infobeans.ai. Cigniti and Xchanging redirect to their parents (Coforge and DXC), which are already covered.
