# India industrial batch: manufacturing, auto, engineering, energy, infra, metals, chemicals, conglomerates

Branch `feat/india-industrial-batch`. Entries are in `batch-industrial-entries.json` (providers.json untouched). Every added entry was run once through `node sources/bridge.mjs` and returned that employer's own postings. Run date 2026-10-18.

## Counts

| tried | added | duplicate | blocked | no board | needs module | skipped |
|---|---|---|---|---|---|---|
| 265 | 57 | 53 | 25 | 85 | 40 | 5 |

The 57 added boards returned 8,816 postings at test time, 4,021 of them India by location text (India, an Indian city, or an Indian state code next to IN). A bare `IN` is not counted, so boards such as Tata Consumer Products and Apollo Tyres show fewer India jobs than they really have. GE Vernova hit the Workday 2,000-row cap.

**ATS mix (added):** successfactors 24, darwinbox 10, workday 6, oraclecloud 5, phenom 4, turbohire 2, csod 2, icims 1, peoplestrong 1, sensehq 1, smartrecruiters 1

**Needs module, by platform:** custom 20, sf-classic 7, workline 2, talentrecruit 1, tcs-chroma 1, param.ai 1, adrenalin 1, avature 1, zinghr 1, hawksearch 1, peoplesoft 1, ceipal 1, talentrackr 1, workday 1

## Findings worth acting on

- **Classic SAP SuccessFactors portals** (`careerN.successfactors.*/career?company=...` or `sapsf.com/career`, no RMK site) block KEC International, Oberoi Realty, PI Industries, GMR Group, Grundfos, Wartsila and Liebherr India. `successfactors.mjs` only reads RMK/CSB sites, so one classic-portal mode would unlock all seven.
- **Easy custom JSON endpoints:** Bajaj Auto (`/handlers/careers/get-requisitions.ashx`, public JSON of SF requisitions), SRF (`career.srf.com/careerapi/Career/Vacancylist/2/0/0`) and Continental (`POST /en/api/result-list/pagetype-jobs/`).
- **Small changes to existing modules:** Magna is on `wd3.myworkdaysite.com/recruiting/magna/Magna`, which `workday.mjs` cannot map to a CXS endpoint. Siemens Energy's Avature tenant uses `/en_US/jobs/Jobs` instead of `SearchJobs`. Atul's PeopleSoft Fluid portal gets an unexpected page in `peoplesoft.mjs`.
- **Expired TLS certificates** on SF RMK custom domains: careers.renew.com, careers.trentlimited.com, jobs.rpggroup.com (`*.rpggroup.com` expired 2026-08-03). Add them once the certs are renewed. ReNew showed 10 postings with the cert check off.
- **Tenants that are real but empty today:** Shree Cement, V-Guard, Birla Corporation (Darwinbox), Pidilite (PeopleStrong), Hyundai Motor India, Azure Power (SF), KEC (TurboHire). Re-check these later.
- **Adani:** careers.adani.com now links ORC site CX_2027 (21 renewables jobs). The existing Adani Group entry reads CX_1 only.
- **Sector caveat:** some global MNC boards are scoped to India with `sfLocation` or a Workday country facet. Where a tenant has no country facet (GE Vernova, Johnson Controls), the board was added global or skipped, as each row says.

## All candidates

| company | sector | ATS | added? | jobs | India jobs | notes |
|---|---|---|---|---|---|---|
| Tata Power | energy | successfactors | yes | 3 | 2 | careers.tatapower.com RMK; small board (3); TPDDL/TPREL subsidiaries post here |
| Titan Company | manufacturing | phenom | yes | 281 | 281 | careers.titan.in |
| Tata Consumer Products | manufacturing | successfactors | yes | 50 | 12 | careers.tataconsumer.com RMK; 46 jobs located bare IN, 4 UK |
| Voltas | manufacturing | talentrecruit | needs module | - | - | voltas.com careers -> voltas.talentrecruit.com/career-page (TalentRecruit ATS) |
| Tata Projects | infrastructure | successfactors | yes | 39 | 34 | careers.tataprojects.com RMK |
| Tata Chemicals | chemicals | darwinbox | yes | 8 | 8 | tclmywow.darwinbox.com (.com host) |
| Tata Communications | conglomerate | spire2grow | duplicate | - | - | jobs.tatacommunications.com is a Spire.AI (spire2grow) Flutter portal; already in seeder-listed batch-listed-entries.json |
| Tata AutoComp Systems | auto | successfactors | yes | 11 | 11 | careers.tataautocomp.com RMK |
| Tata Advanced Systems | engineering | tcs-chroma | needs module | - | - | careers link -> chroma.tcsapps.com/webhcm/tslt/careers (TCS Chroma HCM) |
| Trent | conglomerate | successfactors | blocked | - | - | careers.trentlimited.com is SF RMK but its TLS certificate has expired, so the provider's fetch fails |
| Tata International | conglomerate | successfactors | yes | 3 | 2 | careers.tatainternational.com RMK; small board |
| Tata Realty and Infrastructure | infrastructure | oraclecloud | yes | 47 | 47 | fa-epba ORC site CX; tatahousing.com/career links to the same board |
| Tata Housing | infrastructure | oraclecloud | duplicate | - | - | same ORC board as Tata Realty and Infrastructure (added in this batch) |
| Rallis India | chemicals | - | no board | - | - | rallis.com careers redirects to /people; no job board linked |
| Tata Hitachi | engineering | - | blocked | - | - | careers.tatahitachi.co.in returns 307 JS redirect then 503 |
| Tata Electronics | manufacturing | successfactors | yes | 139 | 139 | careers.tataelectronics.com RMK |
| Tata Power Renewable Energy | energy | successfactors | duplicate | - | - | posts on careers.tatapower.com (TPREL jobs appear there); tatapowerrenewables.com/careers 404 |
| Tata Steel | metals | ripplehire | duplicate | - | - | already in providers.json (tatasteel.ripplehire.com) |
| Tata Motors | auto | successfactors | duplicate | - | - | already in providers.json (careers.tatamotors.com); site also links tatamotors.turbohire.co |
| Tata Elxsi | engineering | tata-elxsi | duplicate | - | - | already in providers.json |
| Reliance Industries | conglomerate | ripplehire | duplicate | - | - | already in providers.json; main careers.ril.com is bespoke ASP.NET + rcareers.ril.com SAP BSP |
| Adani Ports and SEZ | infrastructure | oraclecloud | duplicate | - | - | careers.adani.com -> eibd ORC tenant = existing Adani Group entry (site CX_1); careers.adani.com currently links site CX_2027 (21 jobs, renewables sites) which the existing entry does not read |
| Adani Green Energy | energy | oraclecloud | duplicate | - | - | group tenant eibd (Adani Group) |
| Adani Enterprises | conglomerate | oraclecloud | duplicate | - | - | group tenant eibd (Adani Group) |
| Adani Power | energy | oraclecloud | duplicate | - | - | group tenant eibd (Adani Group) |
| Adani Total Gas | energy | oraclecloud | duplicate | - | - | group tenant eibd (Adani Group) |
| Mahindra & Mahindra | auto | successfactors | duplicate | - | - | already in providers.json (jobs.mahindracareers.com) |
| Mahindra Lifespaces | infrastructure | successfactors | duplicate | - | - | posts on jobs.mahindracareers.com (M&M group board) |
| Mahindra Logistics | infrastructure | darwinbox | duplicate | - | - | already in providers.json (nectar.darwinbox.in) |
| Maruti Suzuki | auto | param.ai | needs module | - | - | careers -> maruti.app.param.ai/jobs/ (Param.ai ATS) |
| Hero MotoCorp | auto | successfactors | yes | 59 | 50 | jobs.heromotocorp.com RMK |
| TVS Motor Company | auto | darwinbox | duplicate | - | - | already in providers.json |
| Royal Enfield | auto | phenom | yes | 84 | 81 | careers.royalenfield.com us/en |
| Eicher Motors | auto | phenom | duplicate | - | - | eicher.in careers links Royal Enfield and VECV boards |
| VE Commercial Vehicles | auto | - | blocked | - | - | careers.vecv.in Cloudflare challenge (403 Just a moment) |
| Ashok Leyland | auto | darwinbox | duplicate | - | - | already in providers.json |
| Ather Energy | auto | darwinbox | duplicate | - | - | already in providers.json |
| Ola Electric | auto | turbohire | duplicate | - | - | olacareers.turbohire.co = existing Ola entry (same orgId) |
| Sonalika Tractors | auto | darwinbox | yes | 4 | 4 | sonalika.darwinbox.in linked from sonalika.com/careers.html |
| Hyundai Motor India | auto | successfactors | no board | 0 | 0 | careers.hyundai.co.in RMK live but 0 postings (RMK and CSB both empty) |
| Kia India | auto | custom | needs module | - | - | career.kiaindia.net/kiaindia/ bespoke portal |
| Skoda Auto Volkswagen India | auto | darwinbox | yes | 6 | 6 | skoda-vw.darwinbox.in linked from skoda-vw.co.in/current-openings |
| JSW MG Motor India | auto | darwinbox | duplicate | - | - | MG Motor India already in batch-in-leads-entries.json |
| Ultraviolette Automotive | auto | zohorecruit | duplicate | - | - | already in providers.json (ultraviolette.zohorecruit.in); re-verified live: 33 jobs |
| River Mobility | auto | custom | needs module | - | - | rideriver.com/careers/current-openings server-rendered Next.js CMS list |
| Larsen & Toubro | engineering | peoplestrong | duplicate | - | - | already in providers.json |
| L&T Technology Services | engineering | sensehq | duplicate | - | - | already in providers.json |
| Godrej & Boyce | engineering | custom | needs module | - | - | godrejenterprises.com/about-us/careers/openings lists 38 vacancies linking careeropportunities.godrejenterprises.com/CareerWEB/vacancy-details?SRNO= (bespoke) |
| Godrej Industries | conglomerate | phenom | duplicate | - | - | existing Godrej entry (careers.godrejindustries.com) |
| Mahindra Susten | energy | - | no board | - | - | mahindrasusten.com/career is a culture page with no job list or ATS link |
| Bajaj Auto | auto | custom | needs module | - | - | bajajauto.com/careers/why-us loads GET /handlers/careers/get-requisitions.ashx (3.9 MB JSON of SF requisitions, no auth) - easy module |
| Force Motors | auto | - | no board | - | - | forcemotors.com/people has no openings or ATS link |
| Escorts Kubota | auto | - | no board | - | - | no careers link on escortskubota.com; /careers 404 |
| Toyota Kirloskar Motor | auto | successfactors | yes | 1 | 0 | careers.toyotabharat.com SF CSB; only 1 live posting today (no location field) |
| Olectra Greentech | auto | custom | needs module | - | - | olectra.com/career server-rendered list of /openings/<slug> pages |
| Simple Energy | auto | - | no board | - | - | no careers link on simpleenergy.in; /careers 404 |
| Piaggio Vehicles India | auto | - | no board | - | - | no careers link on piaggio-cv.co.in; /careers 404 |
| Godrej Properties | infrastructure | phenom | duplicate | - | - | careers.godrejindustries.com/in/en/godrejproperties = existing Godrej phenom tenant |
| JSW Steel | metals | darwinbox | yes | 35 | 35 | myjsw.darwinbox.in linked from jswsteel.in/careers (separate from the JSW Group TurboHire board) |
| JSW Energy | energy | turbohire | duplicate | - | - | jswenergy.in/careers -> existing JSW Group TurboHire board |
| Hindalco Industries | metals | peoplestrong | duplicate | - | - | careers.adityabirla.com/metals -> abgcareers.peoplestrong.com (existing Aditya Birla Group) |
| UltraTech Cement | manufacturing | peoplestrong | duplicate | - | - | jobs-at-ultratech -> abgcareers.peoplestrong.com (existing Aditya Birla Group) |
| Novelis | metals | icims | yes | 142 | 0 | Hindalco subsidiary; found via careers.adityabirla.com/metals; board is North America-heavy, 0 India postings at test time |
| Hindustan Zinc | metals | linkedin | no board | - | - | hzlindia.com/careers/join-us only links LinkedIn job search |
| Ambuja Cements | manufacturing | oraclecloud | duplicate | - | - | ambujacement.com careers -> careers.adani.com (existing Adani Group ORC tenant) |
| ACC | manufacturing | oraclecloud | duplicate | - | - | acclimited.com careers -> careers.adani.com (existing Adani Group ORC tenant) |
| Shree Cement | manufacturing | darwinbox | no board | 0 | 0 | shreecement.darwinbox.in is the real tenant (linked from shreecement.com) but shows 0 open jobs; re-check later |
| BEML | engineering | - | no board | - | - | bemlindia.in/careers posts PDF recruitment notices only (government-style; left to gov agent) |
| Data Patterns | engineering | - | no board | - | - | datapatternsindia.com careers pages have no job list or ATS link |
| ReNew | energy | successfactors | blocked | - | - | careers.renew.com is SF RMK (10 postings seen with cert check off) but its TLS certificate has expired, so the provider's fetch fails; add once the cert is renewed |
| Sterling and Wilson | energy | darwinbox | yes | 16 | 16 | sterlingone.darwinbox.in companyId a68d5686b2e581 linked from sterlingandwilson.com/careers |
| Avaada Group | energy | darwinbox | duplicate | - | - | already in providers.json as Avaada (myavaada.darwinbox.in); re-verified live: 26 jobs |
| Azure Power | energy | successfactors | no board | 0 | 0 | careers.azurepower.com SF live, 0 postings (RMK and CSB) |
| KEC International | infrastructure | sf-classic | needs module | 0 | 0 | kecrpg.com links classic SAP SF portal career8.successfactors.com/career?company=C0014469929P; its TurboHire board (kecrpg.turbohire.co) is live but has 0 vacancies |
| Hero Future Energies | energy | custom | needs module | - | - | herofutureenergies.com/career -> hris.herofutureenergies.com/phrhfe/Recruitment/Profiles/JobList.aspx (self-hosted HRIS ASP.NET) |
| Juniper Green Energy | energy | - | no board | - | - | junipergreenenergy.com/all-jobs shows template placeholder jobs only |
| Kalpataru Projects International | infrastructure | - | no board | - | - | kalpataruprojects.com/career/opportunity -> resume form (/apply), no job list |
| Inox Wind | energy | - | no board | - | - | inoxwind.com/Career has no job list or ATS link |
| Greenko | energy | darwinbox | duplicate | - | - | already in providers.json (Greenko Group) |
| Asian Paints | chemicals | successfactors | duplicate | - | - | already in providers.json (careers.asianpaints.com) |
| Polycab | manufacturing | darwinbox | duplicate | - | - | already in providers.json |
| Pidilite Industries | chemicals | peoplestrong | no board | 0 | 0 | pidilitecareers.peoplestrong.com is the real tenant (linked from pidilite.com/careers/current-openings) but shows No Jobs Available; re-check later |
| Berger Paints | chemicals | oraclecloud | yes | 115 | 115 | bergerpaints.com/career Apply Now links -> iabiiz.fa.ocs.oraclecloud.com site CX_1 |
| Kansai Nerolac | chemicals | workline | needs module | - | - | nerolac.com/career-options.html Search Jobs -> hrscapes.workline.hr/candidate (Workline HRMS) |
| Crompton Greaves Consumer | manufacturing | custom | needs module | - | - | crompton.co.in/pages/careers lists openings inline as mailto:recruitment@ links (Shopify page) |
| Finolex Cables | manufacturing | - | no board | - | - | finolex.com/Team/Career has no job list or ATS link |
| JK Cement | manufacturing | - | no board | - | - | only an SF employee login link (performancemanager10) on jkcement.com; no public careers board found |
| V-Guard Industries | manufacturing | darwinbox | no board | 0 | 0 | vguard.darwinbox.in is the real tenant (embedded on vguard.in/careers/apply-now) but shows 0 open jobs |
| KEI Industries | manufacturing | adrenalin | needs module | - | - | kei-ind.com careers -> keihrms.myadrenalin.com/CandidateMAX/#/?CompanyID=KEIIND (Adrenalin HRMS) |
| Blue Star | manufacturing | workline | needs module | - | - | bluestarindia.com/careers -> bluestar.workline.hr/Cportal/GeneralOpening.aspx (Workline; job pages under /CandidatePortal/<guid>) |
| Whirlpool of India | manufacturing | - | blocked | - | - | whirlpoolindia.com currently serves a paused RedirHub placeholder; site unreachable |
| Siemens Energy | energy | avature | needs module | - | - | jobs.siemens-energy.com/en_US/jobs/Jobs is Avature but uses /jobs/Jobs instead of SearchJobs; avature.mjs 404s on it (small path tweak) |
| Havells India | manufacturing | oraclecloud | yes | 722 | 722 | havells.com careers -> iabgcp.fa.ocs.oraclecloud.com site CX_1; req titles are internal codes for some rows |
| Waaree Energies | energy | successfactors | yes | 1 | 0 | waaree.com/careers -> career.waaree.com SF RMK; only 1 posting today |
| Torrent Power | energy | - | blocked | - | - | careers.torrentpower.com (linked from torrentpower.com) did not answer; connection timeout |
| Solar Industries | chemicals | - | blocked | - | - | careers.solargroup.com (linked from solargroup.com) fails the TLS handshake (tlsv1 alert internal error) |
| ACME Solar | energy | - | no board | - | - | acme.in/career has no job list or ATS link |
| Premier Energies | energy | - | no board | - | - | premierenergies.com/career is a culture page with no job list or ATS link |
| CESC | energy | - | no board | - | - | cesc.co.in/careers -> resume upload form (careersResume) only |
| Suzlon | energy | - | blocked | - | - | suzlon.com/careers returns HTTP 500 (server error page) on curl and browser |
| Bajaj Electricals | manufacturing | - | no board | - | - | bajajelectricals.com is a Shopify store; no careers link found |
| Schaeffler India | auto | successfactors | yes | 9 | 9 | schaeffler.co.in job-search -> jobs.schaeffler.com (global RMK) scoped with sfLocation India |
| Alstom India | engineering | successfactors | yes | 213 | 195 | alstom.com/careers -> jobsearch.alstom.com (global RMK) scoped with sfLocation India |
| Atlas Copco | engineering | successfactors | skipped | - | - | jobs.atlascopcogroup.com is SF CSB (1,323 jobs, 14 locales) but India postings carry no location, so the India filter returns 0; unscoped crawl is very heavy |
| GE Vernova | energy | workday | yes | 2000 | 236 | careers.gevernova.com -> gevernova.wd5 Vernova_ExternalSite; global board (no country facet), ~2,220 jobs, run capped at 2,000; same shape as the existing GE Aerospace entry |
| Hitachi India | energy | workday | yes | 776 | 710 | hitachienergy.com/in careers -> hitachi.wd1 site hitachi (Hitachi group board incl. Hitachi Energy) scoped to India via locationCountry facet |
| Vikram Solar | energy | oraclecloud | yes | 10 | 10 | vikramsolar.com careers -> iabqiz.fa.ocs ORC site CX_1 |
| Prestige Group | infrastructure | successfactors | yes | 4 | 2 | jobs.prestigeconstructions.com RMK; 4 postings, locations are internal site codes |
| Sobha | infrastructure | peoplestrong | duplicate | - | - | already in providers.json (Sobha Limited) |
| Lodha Group | infrastructure | peoplestrong | yes | 22 | 21 | lodhagroup.com/hr/explore-career -> lodhacareers.peoplestrong.com |
| Brigade Group | infrastructure | darwinbox | duplicate | - | - | already in providers.json (brigadegroup.darwinbox.in); re-verified live: 52 jobs |
| Oberoi Realty | infrastructure | sf-classic | needs module | - | - | oberoirealty.com/careers -> classic SAP SF portal career44.sapsf.com/career?company=oberoireal (no RMK site) |
| Puravankara | infrastructure | darwinbox | duplicate | - | - | already in providers.json (purvapeoplefirst.darwinbox.in); re-verified live: 6 jobs |
| IRB Infrastructure | infrastructure | zinghr | needs module | - | - | irb.co.in/home/careers embeds zingnext.zinghr.com/portal/embed/career-website?CareerClientKey=BHSWY-NMS14-MMETX (ZingHR) |
| Dilip Buildcon | infrastructure | custom | no board | - | - | careers.dilipbuildcon.com (WordPress) says no current openings |
| UPL | chemicals | successfactors | yes | 39 | 8 | careers.upl-ltd.com RMK; global board (Pune plus US/LatAm/NZ) |
| SRF | chemicals | custom | needs module | - | - | career.srf.com/Joblisting Angular app over GET /careerapi/Career/Vacancylist/2/0/0 (public JSON) - easy module |
| Deepak Nitrite | chemicals | darwinbox | duplicate | - | - | already in providers.json (Deepak Group) |
| Aarti Industries | chemicals | darwinbox | duplicate | - | - | already in providers.json |
| Navin Fluorine | chemicals | custom | needs module | - | - | nfil.in/careers lists openings as WordPress posts (/careers/<slug>) |
| Gujarat Fluorochemicals | chemicals | - | no board | - | - | gfl.co.in/Our_People.php has only a career-ladder PDF |
| PI Industries | chemicals | sf-classic | needs module | - | - | piindustries.com/careers -> classic SAP SF portal career10.successfactors.com/career?company=PI |
| Galaxy Surfactants | chemicals | darwinbox | yes | 21 | 21 | mygalaxy.darwinbox.in linked from galaxysurfactants.com/careers |
| BASF India | chemicals | successfactors | duplicate | - | - | BASF already in providers.json (basf.jobs, sfLocation India) |
| Jindal Stainless | metals | darwinbox | duplicate | - | - | already in providers.json (jslhrms.darwinbox.in); re-verified live: 119 jobs |
| Jindal Steel | metals | - | no board | - | - | jindalsteel.in/career-opportunity is a benefits page with no job list or ATS link |
| APL Apollo | metals | hrone | no board | - | - | aplapollo.com/career only links the HROne employee login and careers@ mail |
| ITC | conglomerate | - | no board | - | - | itcportal.com careers pages are editorial; no job list or ATS link |
| RPG Group | conglomerate | successfactors | blocked | - | - | jobs.rpggroup.com is SF RMK but its *.rpggroup.com TLS cert expired 2026-08-03, so fetch fails |
| Piramal Realty | infrastructure | turbohire | yes | 10 | 10 | piramalrealty.com/careers -> piramalrealty.turbohire.co careerpage |
| Wipro Infrastructure Engineering | engineering | successfactors | yes | 23 | 23 | wiproinfra.com/careers -> jobs.wiproenterprises.com/Wiproinfra (brand path on shared Wipro Enterprises RMK) |
| Wipro Consumer Care | manufacturing | successfactors | yes | 1 | 1 | jobs.wiproenterprises.com/wiprowcc brand path; 1 posting today |
| Raymond | conglomerate | - | no board | - | - | raymond.in/career has no job list or ATS link |
| Coromandel International | chemicals | - | no board | - | - | coromandel.biz/careers has no job list or ATS link |
| DLF | infrastructure | - | no board | - | - | dlf.in/career-page.php is a resume form |
| Afcons Infrastructure | infrastructure | - | no board | - | - | afcons.com has no careers page (/careers 404) |
| Shapoorji Pallonji | infrastructure | - | no board | - | - | no careers link on shapoorjipallonji.com |
| NCC Limited | infrastructure | - | no board | - | - | ncclimited.com/opportunities-at-ncc: email careers@nccltd.in only |
| Welspun | conglomerate | - | no board | - | - | no careers link on welspun.com |
| Murugappa Group | conglomerate | - | no board | - | - | murugappa.com has no careers page (/careers 404); businesses recruit separately |
| Orient Electric | manufacturing | darwinbox | duplicate | - | - | already in providers.json; orientelectric.com/pages/careers also links orientelectric.app.param.ai |
| Thermax | engineering | darwinbox | duplicate | - | - | already in providers.json |
| Siemens Limited India | engineering | avature | duplicate | - | - | siemens.com jobs -> jobs.siemens.com = existing Siemens Avature entry |
| Cummins India | engineering | oraclecloud | duplicate | - | - | existing Cummins ORC entry (scoped to India locationId); cumminsindia.com/careers 307 to cummins careers |
| Valeo | auto | workday | duplicate | - | - | already in providers.json |
| Amara Raja | auto | peoplestrong | duplicate | - | - | already in providers.json |
| Minda Corporation | auto | darwinbox | duplicate | - | - | Spark Minda already in providers.json (sparkminda-hris.darwinbox.in) |
| Dixon Technologies | manufacturing | darwinbox | duplicate | - | - | already in providers.json |
| Hindustan Aeronautics | engineering | - | duplicate | - | - | covered in seeder-gov batch-gov-entries.json |
| Samvardhana Motherson | auto | custom | needs module | - | - | careers.motherson.com/en/jobs is a Next.js + DatoCMS site; listing at /_next/data/<buildId>/en/jobs.json (~400 KB, build id rotates) |
| Daikin Airconditioning India | manufacturing | custom | needs module | - | - | daikinindia.com/careers/current-openings server-rendered Drupal list, paged ?page=N |
| Aptiv | auto | hawksearch | needs module | - | - | aptiv.com/en/jobs/search is driven by aptivcareers.searchapi-na.hawksearch.com/api/v2/search (Hawksearch) |
| Brakes India | auto | - | no board | - | - | brakesindia.com/careers has no job list or ATS link |
| Lucas TVS | auto | - | no board | - | - | lucastvs.com/careers redirects to a /lander parking page |
| Bharat Forge | auto | - | no board | - | - | bharatforge.com/careers: email careers@kalyani.in / hrd@ only |
| Sundram Fasteners | auto | - | no board | - | - | sundram.com/career.php: email careers@sfl.co.in only |
| Rane Group | auto | peoplestrong | duplicate | - | - | already in providers.json (careers-rane.peoplestrong.com) |
| Grundfos | engineering | sf-classic | needs module | - | - | grundfos.com/careers -> classic SAP SF portal career5.successfactors.eu/career?company=grundfosP1 |
| Exide Industries | auto | custom | needs module | - | - | careers.exideindustries.com/current-vacancy.aspx bespoke ASP.NET list |
| John Deere | engineering | - | no board | - | - | deere.com careers page did not expose a board link to a plain fetch (JS app); not resolved |
| Sandvik India | engineering | workday | yes | 8 | 7 | home.sandvik job-search -> sandvik.wd3 sandvik-jobs, scoped by the tenant's Country facet (India) |
| Danfoss India | engineering | successfactors | yes | 39 | 39 | danfoss.com careers -> jobs.danfoss.com (SF CSB) scoped with sfLocation India |
| Carrier India | engineering | workday | yes | 58 | 52 | jobs.carrier.com (Radancy front) applies on carrier.wd5 site jobs; scoped via location_Country facet (India) |
| CNH India | engineering | successfactors | yes | 15 | 15 | careers.cnh.com -> join.cnh.com (SF CSB) scoped with sfLocation India |
| Mahle India | auto | successfactors | yes | 10 | 10 | jobs.mahle.com/india -> careers.mahle.com RMK scoped with sfLocation India |
| Forvia HELLA | auto | csod | yes | 462 | 17 | forvia.com/careers links hella.csod.com careersite 3 (HELLA, a Forvia company); global board |
| Visteon | auto | darwinbox | yes | 93 | 49 | visteon.com/careers links visteon-panorama.darwinbox.com (global Darwinbox board, half India); also an UltiPro board for the Americas |
| Uno Minda | auto | darwinbox | yes | 48 | 48 | unominda.com/career -> inspire-unominda.darwinbox.in |
| Varroc Engineering | auto | sensehq | yes | 65 | 64 | varroc.com/careers -> varroc.sensehq.com |
| Sansera Engineering | auto | successfactors | yes | 130 | 124 | careers.sansera.in SF CSB; the /sansera/ brand path the site links returns nothing, the origin works |
| JCB India | engineering | successfactors | yes | 12 | 7 | jcb.com/en-IN careers -> career-in.jcb.com RMK |
| CEAT | auto | turbohire | yes | 3 | 1 | ceat.com/career-landing links ceat.turbohire.co careerpage; 3 postings today (plant/office names as location) |
| MRF | auto | - | no board | - | - | mrftyres.com links mrfconnect.mrfindia.net, a login-gated HR portal |
| JK Tyre | auto | custom | no board | - | - | jktyre.com/career/jobs is the company's own list; no openings today |
| Amber Enterprises | manufacturing | naukri | no board | - | - | ambergroupindia.com/careers only links its Naukri company page |
| Kaynes Technology | manufacturing | - | no board | - | - | no careers link on kaynestechnology.co.in (only a recruitment-fraud notice) |
| Syrma SGS | manufacturing | custom | needs module | - | - | syrmasgs.com/job-listing lists WordPress job posts (/jobs/<slug>) |
| Bharat Electronics | engineering | - | no board | - | - | bel-india.in/job-notifications posts government notices (PDF) and points to ncs.gov.in; left to gov agent |
| Apollo Tyres | auto | csod | yes | 38 | 2 | corporate.apollotyres.com/careers -> apollotyres.csod.com careersite 1; 16 postings located bare IN, rest NL/HU/DE/US |
| Godrej Consumer Products | manufacturing | - | blocked | - | - | godrejcp.com/careers returns Akamai 403 Access Denied to the browser probe; static pages showed no ATS link |
| Vedanta | metals | darwinbox | yes | 29 | 24 | vedantalimited.com/eng Join us -> vhr.darwinbox.in |
| Dalmia Bharat | manufacturing | - | no board | - | - | dalmiabharat.com/careers has no job list or ATS link |
| The Ramco Cements | manufacturing | - | no board | - | - | no careers link on ramcocements.in (only a fake-job disclaimer) |
| Kirloskar Oil Engines | engineering | custom | needs module | - | - | kirloskaroilengines.com/careers/job-opportunities server-rendered list (52 open jobs) |
| Kirloskar Pneumatic | engineering | custom | needs module | - | - | kirloskarpneumatic.com/work-with-us/job-opportunities-listings server-rendered tabs, details at job-opportunities-details?jobid= |
| SKF India | engineering | successfactors | yes | 63 | 53 | skf.com/in careers -> career.skf.com RMK scoped with sfLocation India |
| Wabtec | engineering | smartrecruiters | yes | 782 | 137 | careers.wabtec.com applies through SmartRecruiters company Wabtec; global board (Bengaluru is the main India site) |
| Timken India | engineering | successfactors | yes | 1 | 1 | timken.com/careers -> careers.timken.com RMK scoped with sfLocation India; 1 India posting today (global board 216) |
| Continental | auto | custom | needs module | - | - | jobs.continental.com (TYPO3) loads POST /en/api/result-list/pagetype-jobs/ JSON |
| Kirloskar Brothers | engineering | - | blocked | - | - | kirloskarpumps.com/careers answers HTTP 503 to curl and browser; no ATS link in the rendered page |
| Mitsubishi Electric India | engineering | - | no board | - | - | mitsubishielectric.in/careers has only an Apply form |
| Endurance Technologies | auto | - | blocked | - | - | endurancegroup.com/careers returned 403 to the static fetch and a 5 KB challenge shell for job-portal |
| Gabriel India | auto | - | no board | - | - | anandgroupindia.com/careers-at-anand/join-usnew is a CLICK TO JOIN form; no job list or ATS |
| Sona Comstar | auto | - | no board | - | - | no careers link on sonacomstar.com; /careers 404 |
| Mahindra CIE | auto | - | blocked | - | - | mahindracie.com/careers 404 and the host stopped answering on retry |
| Piramal Group | conglomerate | darwinbox | duplicate | - | - | piramalgroup.darwinbox.in (linked from piramalfinance.com/careers) is the Piramal Finance board; Piramal Finance already in batch-in-leads-entries.json |
| Atul Ltd | chemicals | peoplesoft | needs module | - | - | atul.co.in careers -> career.atul.co.in PeopleSoft Fluid HRS_CG_SEARCH_FL; peoplesoft.mjs gets an unexpected page (no win0 form), needs a tweak |
| GMR Group | infrastructure | sf-classic | needs module | - | - | gmrgroup.com/careers/working-at-gmr -> classic SAP SF job search performancemanager.successfactors.eu/sf/careers/jobsearch?bplte_company=gmrenterpr |
| Jubilant Ingrevia | chemicals | - | no board | - | - | jubilantingrevia.com careers is a campus-hiring page; no job list or ATS link |
| Vinati Organics | chemicals | - | no board | - | - | vinatiorganics.com/why-work-with-vol has only a HubSpot form |
| Hinduja Group | conglomerate | - | no board | - | - | no careers page on hindujagroup.com (/careers 404); group companies recruit separately |
| Essar | conglomerate | - | no board | - | - | essar.com has no careers board; group companies recruit separately |
| Bajaj Group | conglomerate | - | no board | - | - | bajajgroup.company has no careers page (/careers 404); Bajaj Auto/Finserv/Electricals recruit separately |
| Jubilant Bhartia Group | conglomerate | - | no board | - | - | jubilantbhartia.com has no careers page (/careers 404) |
| Kalyani Group | conglomerate | - | blocked | - | - | kalyanigroup.com did not answer (connection failure on fetch and browser) |
| Birla Corporation | manufacturing | darwinbox | no board | 0 | 0 | birlacorp.darwinbox.in is the real tenant (careers link on birlacorporation.com) but shows 0 open jobs |
| Jakson Group | energy | phenom | yes | 279 | 276 | jakson.com/careers -> careers.jakson.com in/en |
| Alkyl Amines | chemicals | darwinbox | no board | - | - | alkylamines.com/careers links alkyl.darwinbox.in/ms/candidate/careers, which redirects to a candidate login; the public allJobs board answers HTTP 500 |
| Carborundum Universal | manufacturing | custom | needs module | - | - | cumi-murugappa.com/careers/jobs/ bespoke PHP job portal (index.php) |
| Linde India | chemicals | csod | skipped | - | - | linde.in careers -> lindecareers.com -> linde.csod.com careersite 20, which returned 212 Europe postings and 0 India; no India-specific site found |
| Asahi India Glass | manufacturing | ceipal | needs module | - | - | aisglass.com/careers/job-opportunities embeds the Ceipal jobs widget (jobsapi.ceipal.com) |
| Lumax Industries | auto | - | no board | - | - | lumaxworld.in/current-openings.html lists no openings |
| Subros | auto | custom | needs module | - | - | subros.com/career has an inline #job-openings section plus a resume form (/apply-now) |
| ideaForge | engineering | - | no board | - | - | ideaforgetech.com/career shows no job list or ATS link |
| Kirloskar Ferrous | metals | custom | needs module | - | - | kirloskarferrous.com/careers/job-listings server-rendered list (same Kirloskar Liferay platform as KOEL/KPCL), details?job=<id> |
| Johnson Controls | engineering | workday | skipped | - | - | jobs.johnsoncontrols.com -> jci.wd5 site JCI (2,697 global); tenant has no country facet, India only via ~20 location ids, global crawl exceeds the 2,000 cap |
| Thyssenkrupp India | engineering | custom | needs module | - | - | jobs.thyssenkrupp.com is a bespoke group portal; only a US materials Workday tenant links from it |
| Wartsila | engineering | sf-classic | needs module | - | - | wartsila.com/careers -> classic SAP SF career2.successfactors.eu/career?company=Wartsila |
| Liebherr India | engineering | sf-classic | needs module | - | - | liebherr.com/en-in job vacancies -> classic SAP SF career5.successfactors.eu/career?company=LiMySLive |
| Tube Investments of India | auto | - | blocked | - | - | tiindia.com/careers 404 and the host stopped answering the browser probe |
| EID Parry | manufacturing | - | no board | - | - | eidparry.com/careers has a search widget but no job list or ATS link in page or requests |
| Godrej Agrovet | manufacturing | - | blocked | - | - | godrejagrovet.com/careers returns Akamai 403 to the browser; static pages showed no ATS link |
| Triveni Turbine | engineering | - | no board | - | - | triveniturbines.com/Job-Opportunities: email hr@ only |
| Triveni Engineering | manufacturing | - | no board | - | - | trivenigroup.com Join us has no job list or ATS link |
| Apar Industries | manufacturing | - | no board | - | - | apar.com/job-application is a resume form |
| Nuvoco Vistas | manufacturing | - | no board | - | - | no careers link found on nuvoco.com |
| Kajaria Ceramics | manufacturing | - | no board | - | - | kajariaceramics.com/career has no job list or ATS link |
| Cera Sanitaryware | manufacturing | - | no board | - | - | cera-india.com/careers has no job list or ATS link |
| Astral | manufacturing | - | no board | - | - | astralltd.com/careers has no job list or ATS link |
| Finolex Industries | manufacturing | - | no board | - | - | finolexpipes.com/career: email career@finolexind.com only |
| Prince Pipes | manufacturing | - | blocked | - | - | careers.princepipes.com (linked from princepipes.com) did not answer |
| Saint-Gobain India | manufacturing | - | blocked | - | - | saint-gobain.co.in serves a Cloudflare browser check (403) |
| Indigo Paints | chemicals | - | blocked | - | - | indigopaints.com sits behind a reCAPTCHA interstitial |
| Sudarshan Chemical | chemicals | - | no board | - | - | sudarshan.com/careers has an Apply Now form only |
| Clean Science and Technology | chemicals | - | no board | - | - | cleanscience.co.in/career: email career@ only |
| Jindal Saw | metals | - | no board | - | - | jindalsaw.com/people has no job list or ATS link; /careers 404 |
| Welspun Corp | metals | - | no board | - | - | welspuncorp.com/career.php has no job list or ATS link |
| Ratnamani Metals | metals | - | no board | - | - | ratnamani.com/careers.html has no job list or ATS link |
| Elecon Engineering | engineering | - | no board | - | - | elecon.com/careers has no job list or ATS link |
| Jamna Auto | auto | - | no board | - | - | jaispring.com/career.html has no job list or ATS link |
| Renault Nissan Technology | auto | - | blocked | - | - | rntbci.com did not answer (connection failure) |
| Daimler India Commercial Vehicles | auto | - | blocked | - | - | daimlertruck.in did not answer (connection failure) |
| Gulf Oil Lubricants India | chemicals | - | no board | - | - | no careers board linked on gulfoilltd.com |
| Castrol India | chemicals | - | no board | - | - | castrol.com/en_in has no India careers board link (bp group careers) |
| Hindware | manufacturing | - | no board | - | - | no careers link on hindware.com |
| Astra Microwave | engineering | - | blocked | - | - | astramwp.com answers 307 loops; careers page not reachable |
| Parker Hannifin | engineering | - | blocked | - | - | parker.com returns Akamai 403 Access Denied |
| Hyundai Mobis India | auto | - | no board | - | - | mobis.com has no India careers board link |
| Tata Cummins | auto | - | blocked | - | - | tatacummins.com answers 410 blocked domain |
| JSW Paints | chemicals | - | no board | - | - | jswpaints.in/careers has no job list or ATS link (JSW group TurboHire not linked) |
| Sterlite Power | energy | - | no board | - | - | sterlitepower.com now redirects to sterliteelectric.com; no careers board link |
| Bharat Petroleum | energy | - | no board | - | - | bharatpetroleum.in/careers posts government-style recruitment notices; left to gov agent |
| HPCL Mittal Energy | energy | talentrackr | needs module | - | - | hmel.in careers -> hmel.talentrackr.app/Careers/Entity/HMEL3 (Talentrackr; no records at test time) |
| Adani Wilmar | manufacturing | - | no board | - | - | awl.in has no careers board (/careers 404); email careers@awl.in |
| Ingersoll Rand | engineering | - | blocked | - | - | irco.com careers answered HTTP 429 to the static fetch |
| ISGEC Heavy Engineering | engineering | darwinbox | yes | 7 | 7 | isgec.com/careers-job-openings.php -> isgecgrouphrms.darwinbox.in |
| Magna India | auto | workday | needs module | - | - | magna.com/careers -> wd3.myworkdaysite.com/recruiting/magna/Magna (Country facet has India=100); workday.mjs cannot derive the CXS endpoint for myworkdaysite.com hosts |
| Lear India | auto | successfactors | skipped | - | - | lear.com -> jobs.lear.com RMK, but sfLocation India returns unrelated EU/US rows (0 India) |
| Komatsu India | engineering | successfactors | skipped | 0 | 0 | komatsu.com/en-in careers -> komatsu.jobs; SF run with sfLocation India returned 0 |
| Schindler India | engineering | successfactors | yes | 18 | 17 | schindler.in careers -> job.schindler.com/Schindler RMK scoped with sfLocation India |
| Tenneco India | auto | successfactors | yes | 26 | 20 | tenneco.com/careers -> jobs.tenneco.com RMK scoped with sfLocation India |
| KONE India | engineering | workday | yes | 46 | 42 | kone.com careers -> kone.wd3 Careers scoped via the tenant Country facet (India) |
| Otis India | engineering | workday | yes | 47 | 47 | otis.com/en/in careers -> otis.wd504 REC_Ext_Gateway scoped via locationCountry (India) |
| Trane Technologies | engineering | phenom | yes | 1637 | 145 | careers.tranetechnologies.com global/en (Phenom); global board, Bangalore is the India hub |
| Nayara Energy | energy | oraclecloud | yes | 6 | 6 | nayaraenergy.com careers -> fa-escq ORC site CX_1001 |
