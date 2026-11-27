# India consumer / FMCG / pharma / health / retail / telecom / media / logistics / travel / edtech / real-estate batch

Entries: `batch-consumer-entries.json` (19 entries, providers.json not edited).

## Summary

| tried | added | duplicate | blocked | needs module | no board (no supported ATS found) | no board (ATS live, not added) |
|---|---|---|---|---|---|---|
| 278 | 19 | 33 | 30 | 27 | 156 | 13 |

Added ATS mix: oraclecloud 6, darwinbox 3, successfactors (RMK) 3, workday 2, zwayam 2, smartrecruiters 1, peoplestrong 1, sensehq 1.

Top "needs module" platforms: SAP SuccessFactors classic `career?company=` portals (Biocon/Biocon Biologics, DMart, Jyothy Labs, Oberoi Realty), TalentRecruit (Aurobindo, Zydus Wellness), then one-offs (ZingHR, Zappyhire, HONO, Adrenalin CandidateMAX, SAP E-Recruiting BSP). The rest are bespoke JSON/WordPress/PHP endpoints on the company's own site; each row below names the endpoint.

## How each row was decided

- The ATS came from the company's own careers page: a headless Chromium load recording links, iframes and network requests (images, fonts and media blocked), run in up to three passes: the guessed `/careers` URL, then the homepage plus up to two careers-looking links, then the deeper careers URL found in pass 2, also recording XHR endpoints. No slugs were guessed. Each target was fetched sequentially, with a ≥1.6 s gap between pages.
- Every added entry passed one `node sources/bridge.mjs '<entry>'` run that returned that employer's postings. India jobs are counted from the job `location`, matching "India" or Indian city or state names, never bare "IN". Where locations are plant codes (Marico) or a single-city hospital (Hinduja), the count was checked by hand and is noted in the row.
- Global boards were scoped to India where the module supports it. The India `locationId` comes from the tenant's own LOCATIONS facet (Oracle: Hilton, DP World, Aster) or from `sfLocation: India` (Hershey). Aster's verify run was unscoped (640, 197 India); the India facet count, 197, matches the regex count, so the entry carries the `locationId`.
- Dedupe used normalized names plus tenant hosts against providers.json and every parallel batch's `batch-*-entries.json` as of the commit. Several targets were added in parallel by seeder-gcc-batch, seeder-industrial and seeder-listed (P&G, Colgate, Abbott, Sanofi, PepsiCo, Marriott, Berger, Prestige, Tejas, Tata Tele, Tata Consumer, Titan, Tata Communications, Wipro Consumer Care, Lodha, STL, Nykaa); those are marked duplicate even where this run verified the same tenant.
- Blocked means HTTP 403/405, a challenge page ("Just a moment", "Challenge Validation", "Access Denied"), or Chromium `ERR_HTTP2_PROTOCOL_ERROR`, the usual Akamai bot refusal. There were no retries, stealth or proxies. Workable was skipped.
- darwinbox, keka and peoplestrong tenants that answered with 0 jobs are not added; they are listed under "ATS live, not added" so they can be re-probed later. Awfis's keka page had no org id, which is the keka trap.
- New `domain` values: `fmcg`, `pharma`, `healthcare`, `media`, `logistics`, `travel-hospitality`, `real-estate`. Retail and e-commerce use the existing `ecommerce-retail`.

## Per company

| company | sector | ATS | added? | jobs | India jobs | notes |
|---|---|---|---|---|---|---|
| ITC | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://itcportal.com/careers.html |
| Nestle India | FMCG | - | no |  |  | blocked: 403 Just a moment... |
| Dabur | FMCG | custom Pimcore | no |  |  | needs module: custom Pimcore GraphQL POST dabur.com/pimcore-graphql-webservices/Jobs?apikey=… (page /join-us/explore-opportunities) |
| Marico | FMCG | sensehq | yes | 5 | 5 | added: All postings are Indian plant/office codes (Perundurai IN092, Corporate Centre IN001). |
| Emami | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.emamiltd.in/ |
| Godrej Consumer Products | FMCG | - | no |  |  | blocked: 403 Access Denied |
| Colgate-Palmolive India | FMCG | successfactors | no | 54 | 54 | duplicate: seeder-gcc-batch "Colgate-Palmolive" (same RMK tenant jobs.colgate.com) |
| Tata Consumer Products | FMCG | successfactors | no |  |  | duplicate: seeder-industrial "Tata Consumer Products" |
| Jubilant FoodWorks | FMCG | oraclecloud | yes | 444 | 440 | added: Domino's/Popeyes India operator; tenant site 'jubilant' linked from jubilantfoodworks.com/careers/work-with-us. |
| Varun Beverages | FMCG | oraclecloud | yes | 83 | 74 | added: RJ Corp HCM tenant (rjcorphcm); linked from varunbeverages.com/careers. |
| Procter & Gamble India | FMCG | phenom | no | 37 | 37 | duplicate: seeder-gcc-batch "Procter & Gamble" (same Phenom tenant pgcareers.com) |
| Wipro Consumer Care | FMCG | successfactors | no |  |  | duplicate: seeder-industrial "Wipro Consumer Care" |
| Bajaj Consumer Care | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://bajajconsumercare.com/careers |
| Jyothy Labs | FMCG | SAP SF | no |  |  | needs module: SAP SF classic career44.sapsf.com/career?company=jyothylabs (careers.jyothy.com) |
| Hatsun Agro | FMCG | - | no |  |  | no board: no supported ATS or listing found at chrome-error://chromewebdata/ |
| Parle Agro | FMCG | darwinbox | yes | 174 | 174 | added |
| Haldiram's | FMCG | darwinbox | no | 0 | 0 | no board (ATS live, not added): darwinbox haldiramsaarthi: 0 jobs on live run |
| Bikaji Foods | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.bikaji.com/ |
| Zydus Wellness | FMCG | TalentRecruit | no |  |  | needs module: TalentRecruit zyduswellness.talentrecruit.com |
| Pidilite | FMCG | peoplestrong | no | 0 | 0 | no board (ATS live, not added): peoplestrong pidilitecareers: 0 jobs on live run |
| Berger Paints | FMCG | oraclecloud | no | 115 | 115 | duplicate: seeder-industrial "Berger Paints" (same Oracle tenant iabiiz) |
| Bata India | FMCG | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.bata |
| Page Industries | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://pageind.com/pages/careers#workCulture |
| Raymond | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.raymond.in/career |
| Relaxo Footwears | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://relaxofootwear.com/pages/careers |
| Devyani International | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://dil-rjcorp.com/career/ |
| Sapphire Foods | FMCG | - | no |  |  | blocked: 403 403 - Forbidden |
| Restaurant Brands Asia | FMCG | - | no |  |  | no board: unreachable: page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.burgerk |
| Coca-Cola India | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.coca-colacompany.com/careers |
| PepsiCo India | FMCG | icims | no | 763 | 215 | duplicate: seeder-gcc-batch "PepsiCo" (jibeapply); iCIMS globalcareers-pepsico also verified |
| Mondelez India | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.mondelezinternational.com/careers/early-careers/ |
| Unilever | FMCG | workday | no |  |  | duplicate: providers.json "Hindustan Unilever" (same Workday tenant unilever.wd3) |
| Mother Dairy | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.motherdairy.com/Career |
| Sun Pharma | Pharma | - | no |  |  | blocked: 200 Careers | Work with Us - Sun Pharmaceutical |
| Dr. Reddy's | Pharma | smartrecruiters | yes | 98 | 46 | added: Global SmartRecruiters board linked from careers.drreddys.com; about half the postings are in India. |
| Cipla | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.cipla.com/careers |
| Lupin | Pharma | successfactors | yes | 114 | 52 | added: RMK site careers.lupin.com; global board, India share is the larger part (locations are often plant names like Airoli/Santacruz). |
| Biocon | Pharma | SAP SF | no |  |  | needs module: SAP SF classic portal career10.successfactors.com/career?company=bioconlimi (no RMK site) |
| Biocon Biologics | Pharma | SF classic | no |  |  | duplicate: same SF classic portal as Biocon (company=bioconlimi) |
| Glenmark | Pharma | custom WordPress | no |  |  | needs module: custom WordPress POST career.glenmarkpharma.com/wp-content/themes/oceanwp/php/ajax_load_joblist.php |
| Torrent Pharma | Pharma | - | no |  |  | blocked: 403 |
| Alkem | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.alkemlabs.com/career |
| Aurobindo Pharma | Pharma | TalentRecruit | no |  |  | needs module: TalentRecruit aurobindo.talentrecruit.com/Search/ |
| Mankind Pharma | Pharma | static | no |  |  | needs module: static JSON mankindpharma.com/wp-content/uploads/mankind_jobs.json |
| Divi's Laboratories | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.divislabs.com/api-manufacturing-company/employees/#tab-careers |
| Syngene | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.syngeneintl.com/careers/ |
| Piramal Pharma | Pharma | workday | yes | 260 | 91 | added: Global board; Indian sites often appear as state abbreviations (Ennore, TN), so the India regex undercounts. |
| Abbott India | Pharma | phenom | no | 199 | 199 | duplicate: seeder-gcc-batch "Abbott" (same Phenom tenant jobs.abbott) |
| Sanofi India | Pharma | radancy | no | 972 | 91 | duplicate: seeder-gcc-batch "Sanofi" (same Radancy tenant) |
| Ipca Laboratories | Pharma | custom PHP | no |  |  | needs module: custom PHP POST ipca.com/current-job-opening/get_current_open_job_data.php |
| Natco Pharma | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.natcopharma.co.in/ |
| Ajanta Pharma | Pharma | custom JSON | no |  |  | needs module: custom JSON GET ajantapharma.com/ajanta/Career/work_with_us/data |
| Granules India | Pharma | custom JSON | no |  |  | needs module: custom JSON GET careers.mygranules.com/api/jobs |
| Laurus Labs | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.lauruslabs.com/careers.html |
| JB Pharma | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://jbpharma.com/careers/ |
| Eris Lifesciences | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.eris.co.in/career/life-at-eris |
| Intas Pharmaceuticals | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.intaspharma.com/careers/ |
| Wockhardt | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.wockhardt.com/careers/introduction/ |
| Hetero | Pharma | - | no |  |  | no board: unreachable: page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.heterow |
| MSN Laboratories | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://msnlabs.com/ |
| Jubilant Pharmova | Pharma | custom server-rendered | no |  |  | needs module: custom server-rendered list jubilantpharmova.com/careers/current-openings |
| Gland Pharma | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://glandpharma.com/home |
| Strides Pharma | Pharma | - | no |  |  | no board: no supported ATS or listing found at https://www.strides.com/careers |
| Emcure | Pharma | - | no |  |  | blocked: 403 Access Denied |
| Apollo 24/7 | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.apollo247.com/ |
| Fortis Healthcare | Healthcare | - | no |  |  | blocked: 403 Access Denied | Fortis Healthcare |
| Max Healthcare | Healthcare | - | no |  |  | blocked: 403 Access Denied |
| Narayana Health | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://jobs.narayanahealth.org/NH-India/ |
| Manipal Hospitals | Healthcare | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://careers. |
| Medanta | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.medanta.org/careers |
| Aster DM Healthcare | Healthcare | oraclecloud | yes | 640 (197 after India scope) | 197 | added: Tenant covers India + GCC; scoped to India with locationId (facet count 197 = verified India count). |
| Rainbow Children's Hospital | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.rainbowhospitals.in/careers |
| KIMS Hospitals | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.kimshospitals.com/careers/ |
| CARE Hospitals | Healthcare | peoplestrong | no | 0 | 0 | no board (ATS live, not added): peoplestrong carecareers: 0 jobs on live run |
| Cloudnine Hospitals | Healthcare | ZingHR | no |  |  | needs module: ZingHR GET mservices.zinghr.com/recruitment/api/v1/CareerConfig/GetCareerJobPostings?careerClientKey=RTY55-856EF-SDF88 |
| Dr Lal PathLabs | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.lalpathlabs.com/career |
| Metropolis Healthcare | Healthcare | custom PHP | no |  |  | needs module: custom PHP metropolisindia.com/careers/get-states/… |
| Thyrocare | Healthcare | darwinbox | no | 7 | 7 | duplicate: providers.json "PharmEasy" (same darwinbox tenant myhr; PharmEasy owns Thyrocare) |
| Redcliffe Labs | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://redcliffelabs.com/career |
| Healthians | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.healthians.com/career |
| Innovaccer | Healthcare | workable | no |  |  | duplicate: seeder-consumer "Innovaccer" |
| Qure.ai | Healthcare | zohorecruit | no |  |  | duplicate: seeder-consumer "Qure.ai" |
| Nykaa | E-commerce/consumer | skima | no |  |  | duplicate: seeder-listed "Nykaa" |
| Honasa Consumer | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://honasa.in/pages/careers |
| boAt Lifestyle | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.boat-lifestyle.com/pages/boat-careers |
| FirstCry | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at about:blank |
| Glance | E-commerce/consumer | greenhouse | no |  |  | duplicate: seeder-startup-batch "Glance" |
| Snapdeal | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.snapdeal.com/ |
| Tata Digital | E-commerce/consumer | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.tata |
| Tata CLiQ | E-commerce/consumer | darwinbox | yes | 25 | 25 | added: Linked from tatacliq.com/careers (legacy candidate URL, v2 path verified). |
| Ajio | E-commerce/consumer | - | no |  |  | blocked: 403 Access Denied |
| Urban Ladder | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.urbanladder.com/ |
| Bewakoof | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.bewakoof.com/ |
| The Souled Store | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.thesouledstore.com/careers |
| SUGAR Cosmetics | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.sugarcosmetics.com/collections/all-makeup |
| Rebel Foods | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.rebelfoods.com/jobs |
| Country Delight | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://countrydelight.in/ |
| FreshToHome | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.freshtohome.com/ |
| Dunzo | E-commerce/consumer | - | no |  |  | no board: unreachable: page.goto: net::ERR_CONNECTION_REFUSED at https://www.dunzo. |
| DealShare | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://about.dealshare.in/ |
| Jumbotail | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://jumbotail.com/careers/ |
| Ninjacart | E-commerce/consumer | darwinbox | no |  |  | duplicate: providers.json "Ninjacart" |
| Avenue Supermarts (DMart) | Retail | SAP SF | no |  |  | needs module: SAP SF classic portal career10.successfactors.com/career?company=avenuesupe |
| Reliance Retail | Retail | SAP E-Recruiting | no |  |  | needs module: SAP E-Recruiting BSP rcareers.ril.com/sap/bc/bsp/sap/zerec_home_page/home_page.do |
| Trent (Westside/Zudio) | Retail | - | no |  |  | no board: no supported ATS or listing found at https://trentlimited.com/pages/careers |
| Titan Company | Retail | phenom | no |  |  | duplicate: seeder-industrial "Titan Company" |
| Croma (Infiniti Retail) | Retail | - | no |  |  | blocked: 403 Access Denied |
| Spencer's Retail | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.spencersretail.com/ |
| Vishal Mega Mart | Retail | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://www.ab |
| V-Mart Retail | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.vmart.co.in/ |
| Landmark Group India | Retail | peoplestrong | yes | 48 | 45 | added: Lifestyle/Max/Home Centre India; linked from landmarkgroup.com/careers. |
| Decathlon India | Retail | custom site | no |  |  | needs module: custom site joinus.decathlon.in (own /v1 API) |
| IKEA India | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.ikea.com/global/en/jobs/ |
| Metro Brands | Retail | - | no |  |  | blocked: 403 403 Forbidden |
| Tata Communications | Telecom | spire2grow | no |  |  | duplicate: seeder-listed "Tata Communications" |
| Tata Teleservices | Telecom | oraclecloud | no | 101 | 101 | duplicate: seeder-listed "Tata Tele Business Services" (same Oracle tenant) |
| STL (Sterlite Technologies) | Telecom | ripplehire | no |  |  | duplicate: seeder-listed "STL" |
| Tejas Networks | Telecom | oraclecloud | no | 18 | 18 | duplicate: seeder-listed "Tejas Networks" |
| Times Internet | Media | custom HR | no |  |  | needs module: custom HR platform hr.timesinternet.in/api/… (bot-led apply flow) |
| Zee Entertainment | Media | - | no |  |  | blocked: 403 Access Denied |
| JioStar | Media | workday | yes | 243 | 232 | added: Linked from jiostar.com careers. |
| Network18 | Media | - | no |  |  | no board: unreachable: page.goto: Timeout 30000ms exceeded. |
| HT Media | Media | - | no |  |  | no board: no supported ATS or listing found at https://www.htmedia.in/career |
| Culver Max (Sony Pictures Networks India) | Media | - | no |  |  | blocked: 403 Access Denied |
| ABP Network | Media | - | no |  |  | no board: no supported ATS or listing found at https://www.abplive.com/education/jobs |
| India Today Group | Media | - | no |  |  | no board: no supported ATS or listing found at https://www.indiatodaygroup.com/ |
| Saregama | Media | - | no |  |  | no board: no supported ATS or listing found at https://www.saregama.com/ |
| JioSaavn | Media | - | no |  |  | blocked: 403 Access Denied |
| Inshorts | Media | - | no |  |  | no board: no supported ATS or listing found at https://inshorts.com/ |
| VerSe Innovation (Josh) | Media | - | no |  |  | no board: no supported ATS or listing found at https://www.mediainfoline.com/brand/josh-provides-users-an-opportunity-to-be-a-p |
| Blue Dart | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://www.bluedart.com/web/guest/home?p_p_id=com_liferay_login_web_portlet_Log |
| Ecom Express | Logistics | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_DATE_INVALID at https://ecomexpress |
| Shadowfax | Logistics | custom JSON | no |  |  | needs module: custom JSON GET website-backend.shadowfax.in/api/shadowfax/careers/listofopenings |
| Xpressbees | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://www.xpressbees.com/career |
| Rivigo | Logistics | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_DATE_INVALID at https://rivigo.com/ |
| DTDC | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://www.dtdc.com/career/ |
| Gati | Logistics | darwinbox | no | 0 | 0 | no board (ATS live, not added): darwinbox allcargologistics (Allcargo Gati): 0 jobs on live run |
| TCI (Transport Corporation of India) | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://tcil.com/careers/ |
| Allcargo Logistics | Logistics | darwinbox | no | 0 | 0 | no board (ATS live, not added): darwinbox allcargologistics: 0 jobs on live run |
| BlackBuck | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://blackbuck.com/ |
| LetsTransport | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://letstransport.in/ |
| ElasticRun | Logistics | peoplestrong | no | 0 | 0 | no board (ATS live, not added): peoplestrong elasticruncareers: 0 jobs on live run |
| Locus | Logistics | darwinbox | no |  |  | duplicate: providers.json "Locus" |
| Ekart | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://ekartlogistics.com/ekartlogistics-web |
| Safexpress | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://www.safexpress.com/ |
| IndiGo | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.goindigo.in/careers.html |
| Air India | Travel/hospitality | successfactors | yes | 10 | 8 | added: RMK site careers.airindia.com; small board at test time (10). |
| SpiceJet | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.spicejet.com/ |
| EaseMyTrip | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.easemytrip.com/career.html |
| Yatra | Travel/hospitality | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.yatr |
| Cleartrip | Travel/hospitality | turbohire | no |  |  | duplicate: providers.json "Flipkart" (careers.cleartrip.com links to the Flipkart TurboHire board) |
| redBus | Travel/hospitality | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.redb |
| Thomas Cook India | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.thomascook.in/mycareer/career |
| OYO | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.oyorooms.com/ |
| IHCL (Taj) | Travel/hospitality | - | no |  |  | blocked: 403 Access Denied |
| ITC Hotels | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.itchotels.com/in/en |
| Lemon Tree Hotels | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://careers.lemontreehotels.com/ |
| EIH (Oberoi Hotels) | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.oberoigroup.com/ |
| Chalet Hotels | Travel/hospitality | custom WordPress | no |  |  | needs module: custom WordPress admin-ajax at chalethotels.com/careers |
| Mahindra Holidays (Club Mahindra) | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.clubmahindra.com/careers |
| Marriott International | Travel/hospitality | oraclecloud | no | 1496 | 1494 | duplicate: seeder-gcc-batch "Marriott International" (same Oracle tenant ejwl) |
| Hilton | Travel/hospitality | oraclecloud | yes | 411 | 411 | added: Global Hilton Oracle board scoped to India via locationId. |
| Zoomcar | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.zoomcar.com/ |
| FabHotels | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.fabhotels.com/ |
| Byju's | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://byjus.com/careers-at-byjus/ |
| Simplilearn | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.simplilearn.com/careers |
| Scaler | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.scaler.com/careers/ |
| Eruditus | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://eruditus.com/ |
| Testbook | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://globalcareers.testbook.com/ |
| Adda247 | Edtech | keka | no |  |  | duplicate: seeder-startup-batch "Adda247" |
| Classplus | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://classplusapp.com/ |
| Cuemath | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.cuemath.com/en-in/ |
| Embibe | Edtech | darwinbox | no | 0 | 0 | no board (ATS live, not added): darwinbox embibe: 0 jobs on live run |
| Leverage Edu | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://leverageedu.com/work-global/ |
| LEAD Group | Edtech | - | no |  |  | blocked: 403 403 Forbidden |
| Extramarks | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.extramarks.com/careers |
| Seekho | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://seekho.in/category/jobs-career/ |
| Toppr | Edtech | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_DATE_INVALID at https://www.toppr.c |
| NoBroker | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.nobroker.in/careers |
| Square Yards | Real estate | - | no |  |  | blocked: 403 Access Denied |
| MagicBricks | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.magicbricks.com/careers/ |
| Stanza Living | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.stanzaliving.com/ |
| Zolo Stays | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://zolostays.com/careers |
| DLF | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.dlf.in/career-page.php |
| Lodha Group | Real estate | peoplestrong | no |  |  | duplicate: seeder-industrial "Lodha Group" |
| Prestige Group | Real estate | successfactors | no | 4 | 2 | duplicate: seeder-industrial "Prestige Group" (same RMK tenant) |
| Sobha | Real estate | peoplestrong | no |  |  | duplicate: providers.json "Sobha Limited" |
| Godrej Properties | Real estate | - | no |  |  | blocked: 403 Access Denied |
| Paytm Mall | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://paytmmall.com/ |
| JioMart | E-commerce/consumer | - | no |  |  | blocked: 403 Access Denied |
| Moj (ShareChat) | E-commerce/consumer |  | no |  |  | duplicate: providers.json "ShareChat" |
| Rooter | E-commerce/consumer | - | no |  |  | no board: no supported ATS or listing found at https://www.rooter.gg/ |
| Eternal (Zomato) | E-commerce/consumer | - | no |  |  | no board: eternal.com/careers: no ATS link found; left for the Zomato/Blinkit agent |
| Blinkit | E-commerce/consumer | - | no |  |  | no board: eternal.com/careers: no ATS link found; left for the Zomato/Blinkit agent |
| Zepto | E-commerce/consumer | darwinbox | no |  |  | duplicate: providers.json "Zepto" |
| Dream Sports | E-commerce/consumer | trakstar | no |  |  | duplicate: providers.json "Dream11" |
| United Spirits | FMCG | workday | no |  |  | duplicate: seeder-gcc-batch "Diageo" (Diageo India) |
| United Breweries | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.unitedbreweries.com/age-gate/1 |
| Pernod Ricard India | FMCG | workday | no | 81 | 0 | no board (ATS live, not added): workday pernodricard.wd3: global, only 2 India postings (facet) |
| Reckitt | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.reckitt.com/careers/ |
| L'Oreal India | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.loreal.com/en/careers/ |
| Haleon India | FMCG | - | no |  |  | blocked: 200 Challenge Validation |
| Kimberly-Clark India | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://careers.kimberly-clark.com/en |
| Mars | FMCG | workday | no | 0 | 0 | no board (ATS live, not added): workday mars.wd3 External: global, ~5 India postings (facet) |
| Kellanova | FMCG | - | no |  |  | blocked: 405 Access Denied |
| Hershey India | FMCG | successfactors | yes | 9 | 7 | added: Global Hershey RMK board scoped to India via sfLocation. |
| Ferrero | FMCG | SF | no | 0 | 0 | no board (ATS live, not added): SF RMK ferrerocareers.com: "fetch failed" (redirect) |
| Perfetti Van Melle | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.perfettivanmelle.com/careers/ |
| Danone India | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://careers.danone.com/en-global/home.html |
| Bisleri | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.bisleri.com/career |
| Amul (GCMMF) | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://careers.amul.in/ |
| AWL Agri Business | FMCG | darwinbox | yes | 47 | 47 | added: Formerly Adani Wilmar; linked from awl.in/our-people. |
| Patanjali Ayurved | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.patanjaliayurved.net/ |
| Himalaya Wellness | FMCG | Zappyhire | no |  |  | needs module: Zappyhire recruitcareers.zappyhire.com/en/himalayaindia |
| mCaffeine | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.mcaffeine.com/ |
| Minimalist | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://beminimalist.co/ |
| Bombay Shaving Company | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.bombayshavingcompany.com/pages/careers |
| The Man Company | FMCG | - | no |  |  | no board: no supported ATS or listing found at https://www.themancompany.com/ |
| MedPlus | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.medplusindia.com/opportunities.jsp |
| Truemeds | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.truemeds.in/ |
| Pristyn Care | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.pristyncare.com/company/careers/ |
| Ultrahuman | Healthcare | zohorecruit | no | 0 | 0 | no board (ATS live, not added): zohorecruit ultrahuman.zohorecruit.in: 0 jobs on live run |
| HealthKart | Healthcare | custom JSON | no |  |  | needs module: custom JSON GET healthkart.com/veronica/page/data/1/careers |
| Vijaya Diagnostic | Healthcare | Adrenalin | no |  |  | needs module: Adrenalin CandidateMAX vmitr.myadrenalin.com/CandidateMAX/#/?CompanyID=VDC |
| Neuberg Diagnostics | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.neubergdiagnostics.com/ |
| Nova IVF | Healthcare | zwayam | yes | 24 | 22 | added: Zwayam site jobs.novaivffertility.com, company id 16159. |
| Indira IVF | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.indiraivf.com/careers |
| Dr. Agarwal's Eye Hospital | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.dragarwal.com/careers/ |
| HCG Oncology | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.hcghospitals.com/careers |
| Yashoda Hospitals | Healthcare | darwinbox | no | 0 | 0 | no board (ATS live, not added): darwinbox yashoda: 0 jobs on live run |
| Sahyadri Hospitals | Healthcare | custom JSON | no |  |  | needs module: custom JSON GET sahyadrihospital.com/api/get-career-List |
| Kokilaben Hospital | Healthcare | - | no |  |  | no board: no supported ATS or listing found at https://www.kokilabenhospital.com/contacts/careers.html |
| P. D. Hinduja Hospital | Healthcare | zwayam | yes | 39 | 39 | added: Zwayam site careers.hindujahospital.com, company id 15953. Mumbai (Mahim/Khar) only. |
| Pickrr | Logistics | - | no |  |  | no board: unreachable: page.goto: Timeout 30000ms exceeded. |
| NimbusPost | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://nimbuspost.com/careers/ |
| FedEx India | Logistics | - | no |  |  | no board: no supported ATS or listing found at https://www.fedex.com/ |
| DHL India | Logistics | - | no |  |  | blocked: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://www.dhl. |
| DP World India | Logistics | oraclecloud | yes | 157 | 157 | added: Global DP World Oracle board scoped to India via locationId. |
| Accor India | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://careers.accor.com/global/en/ |
| Radisson Hotels | Travel/hospitality | - | no |  |  | blocked: 403 Access Restricted | Radisson Hotel Group |
| Sarovar Hotels | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.sarovarhotels.com/ |
| The Leela Palaces | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://www.theleela.com/careers |
| Wyndham Hotels | Travel/hospitality | - | no |  |  | no board: no supported ATS or listing found at https://careers.wyndhamhotels.com/ |
| BrightChamps | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://brightchamps.com/en-in/careers |
| PlanetSpark | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.planetspark.in/careers |
| Allen Career Institute | Edtech | - | no |  |  | no board: no supported ATS or listing found at https://www.allen.ac.in/apps/selection-results/yesteryears/achievements-prenurtu |
| Aakash Educational Services | Edtech | HONO | no |  |  | needs module: HONO hrconnect.hono.ai/react/career/jobs |
| Doubtnut | Media/gaming | trakstar | no | 0 | 0 | no board (ATS live, not added): trakstar allendigital.hire.trakstar.com: module got HTTP 404 |
| Nazara Technologies | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://www.nazara.com/ |
| Junglee Games | Media/gaming | - | no |  |  | no board: unreachable: page.goto: Timeout 30000ms exceeded. |
| Gameskraft | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://www.gameskraft.com/lander |
| Head Digital Works (A23) | Media/gaming | - | no |  |  | blocked: 200 Access Denied |
| Krafton India | Media/gaming | - | no |  |  | no board: krafton.com crawl hung (no response within the run); not retried |
| Octro | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://www.octro.com/career.html |
| Pratilipi | Media/gaming | custom page | no |  |  | needs module: custom page hub.pratilipi.com/jobs |
| Hungama | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://www.hungama.com/ |
| DB Corp (Dainik Bhaskar) | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://www.dbcorpltd.com/ |
| The Indian Express | Media/gaming | - | no |  |  | no board: no supported ATS or listing found at https://indianexpress.com/careers/ |
| NDTV | Media/gaming | - | no |  |  | blocked: 403 Access Denied |
| Kalyan Jewellers | Retail | custom site | no |  |  | needs module: custom site careers.kalyanjewellers.company/explore |
| Malabar Gold & Diamonds | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.malabargoldanddiamonds.com/in/pan-india/en/jewellery.html |
| Joyalukkas | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.joyalukkas.in/ |
| CaratLane | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.caratlane.com/ |
| BlueStone | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.bluestone.com/ |
| GIVA | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.giva.co/pages/careers |
| FabIndia | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.fabindia.com/ |
| Vedant Fashions (Manyavar) | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.vedantfashions.com/careers/ |
| More Retail | Retail | - | no |  |  | no board: no supported ATS or listing found at https://more.in/careers |
| Lulu Group India | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.lulumall.in/ |
| Vijay Sales | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.vijaysales.com/careers |
| Anarock | Retail | - | no |  |  | no board: no supported ATS or listing found at https://www.anarock.com/company/careers |
| Awfis | Real estate | keka | no | 0 | 0 | duplicate: seeder-listed "Awfis" (keka page here had no org id) |
| Smartworks | Real estate | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_DATE_INVALID at https://www.sworks. |
| IndiQube | Real estate | - | no |  |  | no board: unreachable: page.goto: net::ERR_CERT_COMMON_NAME_INVALID at https://www. |
| Mahindra Lifespaces | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.mahindralifespaces.com/ |
| Oberoi Realty | Real estate | SAP SF | no |  |  | needs module: SAP SF classic career44.sapsf.com/career?company=oberoireal |
| Phoenix Mills | Real estate | oraclecloud | yes | 30 | 30 | added: Linked from careers.thephoenixmills.com. |
| Colive | Real estate | - | no |  |  | no board: no supported ATS or listing found at https://www.colive.com/careers/ |
