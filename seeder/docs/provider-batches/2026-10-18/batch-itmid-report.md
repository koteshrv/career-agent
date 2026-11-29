# India mid-tier IT / ER&D / product / BPO-KPO / consulting batch

Candidates tried: **319**. Added **46** (entries in `batch-itmid-entries.json`; `providers.json` untouched), needs module 64, blocked 11, not added (live board but 0 India / empty / broken) 12, no board 59, skipped (Workable) 1, duplicate 126.

Added boards returned 5,987 jobs in total, 5,255 of them India by location text ("India" or an Indian city/state; bare "IN" not counted).

Method: ATS read from each company's own careers page (headless Chromium request log + links), one `node sources/bridge.mjs` run per entry, sequential with 2 s gaps, no stealth/proxies. Global boards India-scoped where the provider supports it (Workday locationCountry facet, Oracle locationId, Phenom selectedFields.country, Eightfold location, SuccessFactors sfLocation, Jibe ?country=India). Zwayam company_id values were read from each tenant's own main.js. Deduped by normalized name against providers.json and every the parallel batches' `batch-*-entries.json`.

ATS mix of added: oraclecloud 7, darwinbox 5, successfactors 5, zwayam 4, greenhouse 3, jibeapply 3, workday 2, jazzhr 2, phenom 2, turbohire 1, sensehq 1, keka 1, zohorecruit 1, eightfold 1, jobvite 1, pyjamahr 1, adp-workforcenow 1, radancy 1, smartrecruiters 1, trakstar 1, bamboohr 1, icims 1

Top needs-module platforms: custom (own site) 12, custom JSON 8, custom (WP posts) 3, custom (WP) 2, CEIPAL 2, TalentRecruit 2, SuccessFactors legacy career10 2, Clinch-style talent CRM 2, custom (Next.js) 2; plus 29 one-off custom/vendor sites.

## Findings for follow-up

- **Provider bugs/gaps seen on live boards:** `avature.mjs` returns 0 on usijobs.deloitte.com (results use `article__content--result`); `icims.mjs` drops the location on expleo-jobs-in-en (pages show IN-KA-Bangalore etc.); `radancy.mjs` returns 0 on jobs.foundever.com, which is really a SuccessFactors RMK site; two keka tenants (Scrut, MosChip) only work with `keka.orgId` taken from the employer's embed script.
- **Existing entries that are not India-scoped:** Boston Consulting Group (phenom, no country filter; `selectedFields.country: ["India"]` returned 99 of 106 India); PwC (Global_Experienced_Careers has no India facet; PwC India runs its own AEM job search).
- **Token drift:** Bahwan CyberTek's careers link now carries ripplehire token `ncskoGgjoqYnuqre7tUl`, while providers.json has `ObqcM2XVSS1IAmNNWv1H`. The stored token was not retested; worth a recheck.
- **Dedupe:** besides names, every added entry was checked by board host/path, which caught Kapture CX (already present as "Kapture CRM") and same-board entries in the concurrent seeder-listed / seeder-bfsi batches.

| company | sector | ATS | added? | jobs | India jobs | notes |
|---|---|---|---|---|---|---|
| Affine | Analytics | sensehq | added | 4 | 4 |  |
| Exponentia.ai | Analytics | zwayam | added | 22 | 22 | company_id read from the site's main.js |
| Indegene | Analytics | successfactors | added | 21 | 7 | SF RMK (j2w) board; sfLocation India |
| Kanerika | Analytics | zohorecruit | added | 28 | 28 |  |
| Saama Technologies | Analytics | jobvite | added | 15 | 14 |  |
| Sigmoid | Analytics | greenhouse | added | 35 | 30 |  |
| Acuity Knowledge Partners | BPO/KPO | darwinbox | added | 91 | 79 | now branded Acuity Analytics |
| Altisource | BPO/KPO | smartrecruiters | added | 84 | 71 | Bengaluru/Mumbai ops |
| Cactus Communications | BPO/KPO | jibeapply | added | 81 | 47 |  |
| Conduent | BPO/KPO | phenom | added | 153 | 153 | selectedFields country India |
| CorroHealth | BPO/KPO | workday | added | 146 | 108 | India-only Workday site CorroHealthIndia |
| Evalueserve | BPO/KPO | darwinbox | added | 36 | 12 | tenant 'lighthouse' |
| Foundever | BPO/KPO | successfactors | added | 35 | 29 | jobs.foundever.com is SF RMK (radancy returned 0); sfLocation India |
| GeBBS Healthcare Solutions | BPO/KPO | zwayam | added | 38 | 38 | India board on Zwayam; separate US-only Rippling board (ats.rippling.com/gebbs, 18 jobs, 0 India) not added |
| Smart Data Solutions | BPO/KPO | adp-workforcenow | added | 16 | 7 | Chennai + US/Nepal |
| TTEC | BPO/KPO | radancy | added | 332 | 29 | global TalentBrew board; ~9% India |
| UnitedLex | BPO/KPO | oraclecloud | added | 34 | 33 | legal process outsourcing, Gurgaon |
| 1Lattice | Consulting | trakstar | added | 25 | 25 |  |
| Aon | Consulting | jibeapply | added | 25 | 25 | api ?country=India (board total 1,077) |
| Frost & Sullivan | Consulting | bamboohr | added | 49 | 17 | bamboohr tenant linked from frost.com/careers; postings are F&S's own |
| Ipsos India | Consulting | oraclecloud | added | 13 | 13 | locationId India |
| Marsh McLennan | Consulting | phenom | added | 57 | 56 | careers.marshmclennan.com now 301s to careers.marsh.com; covers Oliver Wyman, Mercer, Marsh India; selectedFields country India |
| Expleo | ER&D | icims | added | 49 | 0 | India tenant expleo-jobs-in-en (linked from careers.expleo.com); job pages say IN-KA/IN-MH/IN-TN but icims.mjs returns empty location, so the India regex count is 0 |
| Tessolve | ER&D | darwinbox | added | 49 | 42 | darwinbox.com host |
| Ascendion | Mid-tier IT | eightfold | added | 195 | 194 | jobs.ascendion.com CNAMEs to ascendion.eightfold.ai; eightfold.location India |
| Bristlecone | Mid-tier IT | oraclecloud | added | 148 | 144 |  |
| CloudThat | Mid-tier IT | keka | added | 84 | 75 | linked from cloudthat.com/careers; jobs are CloudThat's |
| Harbinger Group | Mid-tier IT | darwinbox | added | 14 | 14 |  |
| Indium Software | Mid-tier IT | turbohire | added | 26 | 26 |  |
| Iris Software | Mid-tier IT | successfactors | added | 308 | 308 | sfLocation India |
| Photon | Mid-tier IT | oraclecloud | added | 616 | 616 | India-scoped via locationId 300000000433119 (board total 936) |
| Prodapt | Mid-tier IT | jibeapply | added | 48 | 27 | branded Jibe host careers.prodapt.com |
| Quess Corp | Mid-tier IT | oraclecloud | added | 2514 | 2481 | Quess IT Staffing link on quesscorp.com; group-wide board (staffing + IT) |
| R Systems | Mid-tier IT | zwayam | added | 8 | 8 | company_id read from the site's main.js |
| Synechron | Mid-tier IT | workday | added | 84 | 52 | India-scoped via locationCountry facet |
| Synoptek | Mid-tier IT | zwayam | added | 22 | 13 | company_id read from the site's main.js |
| YASH Technologies | Mid-tier IT | successfactors | added | 311 | 289 | sfLocation India |
| AutoRABIT | Product/SaaS | jazzhr | added | 11 | 7 | applytojob board linked from autorabit.com; postings are AutoRABIT's Hyderabad roles |
| Chargebee | Product/SaaS | successfactors | added | 1 | 0 | RMK board jobs.chargebee.com; only 1 (US) posting at test time |
| Contentstack | Product/SaaS | greenhouse | added | 8 | 2 |  |
| HackerEarth | Product/SaaS | jazzhr | added | 5 | 5 | applytojob board; postings are HackerEarth's own Bangalore roles (not a demo board) |
| IBS Software | Product/SaaS | oraclecloud | added | 81 | 63 |  |
| Kale Logistics Solutions | Product/SaaS | darwinbox | added | 3 | 3 | 3 jobs at test time |
| Majesco | Product/SaaS | oraclecloud | added | 31 | 18 |  |
| Netradyne | Product/SaaS | greenhouse | added | 28 | 18 |  |
| Verloop.io | Product/SaaS | pyjamahr | added | 3 | 3 |  |
| Course5 Intelligence | Analytics | custom (own site) | needs module |  |  | c5i.ai/career-apply?job-id= |
| Decimal Point Analytics | Analytics | Hono HRMS | needs module |  |  | dpa.hono.ai getRFRListOnCandidatePortal |
| Gramener | Analytics | custom (WP posts) | needs module |  |  | gramener.com/careers/<role> |
| Access Healthcare | BPO/KPO | custom (own site) | needs module |  |  | accesshealthcare.com/careers/jobs-india/ |
| AGS Health | BPO/KPO | custom JSON | needs module |  |  | jobs.agshealth.com/api/auth-services/jobs/search |
| Concentrix | BPO/KPO | custom (WP + Cloudflare) | needs module |  |  | jobs.concentrix.com/job-search; no listing API seen |
| HGS | BPO/KPO | SuccessFactors legacy career10 | needs module | 66 | 0 | India jobs on career10 company=hindujagloP; careers.joinhgs.com CSB board has 64 jobs with no location, 0 matched India |
| iQor | BPO/KPO | custom JSON | needs module |  |  | jobs.iqor.com/api/alljobs |
| Movate | BPO/KPO | custom (WP) | needs module |  |  | movate.com/careers-at-movate-<country>/?selected_location= |
| R1 RCM | BPO/KPO | Clinch-style talent CRM | needs module |  |  | careers.r1rcm.com pages/blocks, no listing API seen |
| ResultsCX | BPO/KPO | custom JSON | needs module |  |  | careers.resultscx.com/ajax/jobs-in-career-area/india |
| Teleperformance India | BPO/KPO | custom (Umbraco API) | needs module |  |  | tp.com Umbraco/Api/Careers/GetCareersBase; no India-specific board found |
| Vee Technologies | BPO/KPO | custom (own site) | needs module |  |  | veetechnologies.com/careers/professionals/current-openings/* |
| Aranca | Consulting | custom (own site) | needs module |  |  | www2.aranca.com/careers/jobdetails/job/<id> |
| Axtria | Consulting | SuccessFactors legacy career10 | needs module |  |  | career10.successfactors.com company=axtriaindiP; module only reads RMK/CSB sites (404) |
| Bain & Company | Consulting | custom (careers.bain.com recruits) | needs module |  |  | careers.bain.com/recruits (sign-in gated search) |
| BDO India | Consulting | custom (own site) | needs module |  |  | bdo.in/en-gb/careers/new-job-openings |
| Dalberg | Consulting | HRsmart | needs module |  |  | dalberg.hua.hrsmart.com/hr/ats/JobSearch/viewAll |
| Deloitte USI | Consulting | avature (markup variant) | needs module |  |  | usijobs.deloitte.com/en_US/careersUSI Avature; module returns 0 (results use article__content--result). Deloitte South Asia board already in providers.json |
| Everest Group | Consulting | custom (WP posts) | needs module |  |  | everestgrp.com/job/<slug> |
| Forvis Mazars India | Consulting | custom (WP) | needs module |  |  | careers-asia.forvismazars.com/india/ |
| Grant Thornton Bharat | Consulting | TalentRecruit | needs module |  |  | gtprod.talentrecruit.com/career-page |
| Kearney | Consulting | Yello (recsolu) | needs module |  |  | kearney.recsolu.com/job_boards/1 |
| KPMG India | Consulting | TalentRecruit | needs module |  |  | kpmgindia.talentrecruit.com/career-page (KGS + KDN Oracle sites already in providers.json) |
| MarketsandMarkets | Consulting | custom ASP | needs module |  |  | marketsandmarkets.com/Career.asp |
| Nexdigm | Consulting | custom (own site) | needs module |  |  | nexdigm.com/career-details?id= |
| PwC India | Consulting | custom (AEM JSON) | needs module |  |  | pwc.in/careers/experienced-jobs/_jcr_content.dynamic.json; global PwC Workday entry has no India facet |
| RSM India | Consulting | CEIPAL | needs module |  |  | ceipal careerPortalWidget |
| WTW | Consulting | Clinch-style talent CRM | needs module |  |  | careers.wtwco.com same stack as R1 RCM |
| Hinduja Tech | ER&D | custom (Next.js) | needs module |  |  | hindujatech.com careers.json |
| Mindteck | ER&D | custom (Next.js) | needs module |  |  | careers.mindteck.com/s |
| Mistral Solutions | ER&D | custom (WooCommerce AJAX) | needs module |  |  | mistralsolutions.com/career/careers-job-listings |
| Onward Technologies | ER&D | custom PHP | needs module |  |  | onwardgroup.com/careers.php |
| VVDN Technologies | ER&D | custom JSON | needs module |  |  | vvdntech.com/newsroom/careers_and_jobs/get_jobs |
| Aspire Systems | Mid-tier IT | custom (own site) | needs module |  |  | aspiresys.com/openings |
| Calsoft | Mid-tier IT | custom JSON | needs module |  |  | calsoftinc.com/api/careers |
| Cybage | Mid-tier IT | custom ASPX | needs module |  |  | careers.cybage.com/PublicPages |
| e-Zest Solutions | Mid-tier IT | custom (HubSpot pages) | needs module |  |  | e-zest.com/<role> |
| Emids | Mid-tier IT | Bibha.ai | needs module |  |  | emids.bibha.ai/career/emids/ |
| Experion Technologies | Mid-tier IT | custom (WP posts) | needs module |  |  | experionglobal.com/jobs/<slug> |
| Globant | Mid-tier IT | custom (career.globant.com) | needs module |  |  |  |
| HashedIn by Deloitte | Mid-tier IT | custom JSON | needs module |  |  | hashedin.com/data/careers/experiencedJobs.json |
| Ideas2IT | Mid-tier IT | custom (own site) | needs module |  |  | ideas2it.com/careers/<role> |
| Infinite Computer Solutions | Mid-tier IT | BrassRing (Kenexa) | needs module |  |  | sjobs.brassring.com partnerid=26656 siteid=5008 |
| InfoBeans | Mid-tier IT | custom (own site) | needs module |  |  | jobs as pages on infobeans.ai/careers |
| Luxoft | Mid-tier IT | custom (career.luxoft.com) | needs module |  |  | DXC Luxoft own job site |
| Mastech Digital | Mid-tier IT | custom (jobs.mastech.com) | needs module |  |  | jobs.mastech.com/job/GetJobs/... |
| Rishabh Software | Mid-tier IT | Zappyhire | needs module |  |  | rishabhsoft.zappyhire-multitenant-be-prod.zappyhire.com/api/jobs/jobsearch |
| Sify Technologies | Mid-tier IT | Tallite | needs module |  |  | sifycareer.tallite.com/jobs |
| Sopra Steria India | Mid-tier IT | custom (careers.soprasteria.in) | needs module |  |  |  |
| Facilio | Product/SaaS | custom (own site) | needs module |  |  | facilio.com/careers/<role> |
| Gnani.ai | Product/SaaS | custom JSON | needs module |  |  | careers.gnani.ai/api/jobs |
| greytHR (Greytip) | Product/SaaS | greytHR Hire | needs module |  |  | greytip.greythr.com/hire/jobs |
| Intellect Design Arena | Product/SaaS | Adrenalin CandidateMAX | needs module |  |  | cloud.myadrenalin.com/CandidateMAX/#/?CompanyID=INTELLECT |
| Kissflow | Product/SaaS | custom (HubSpot CMS) | needs module |  |  | careers.kissflow.com#viewjobs |
| LambdaTest (TestMu AI) | Product/SaaS | custom JSON | needs module |  |  | api.nova-testmuai.com/v1/public/testmu-ai/jobs |
| Mobileum | Product/SaaS | Salesforce Sites recruit | needs module |  |  | mobileum-node.my.salesforce-sites.com/Recruit/ |
| Netcracker | Product/SaaS | custom (own site) | needs module |  |  | netcracker.com/careers/open-positions/<slug> |
| Newgen Software | Product/SaaS | Newgen OmniRecruit | needs module |  |  | omnirecruit.newgen.co.in CareerPortal.aspx |
| Ozonetel | Product/SaaS | WP Job Openings plugin | needs module |  |  | awsm_job_openings post type |
| Simplilearn | Product/SaaS | CEIPAL | needs module |  |  | careerapi.ceipal.com CareerPortalJobPostings |
| SuperOps | Product/SaaS | custom (own site) | needs module |  |  | superops.com/careers/<role> |
| Tally Solutions | Product/SaaS | custom (WP API) | needs module |  |  | tallysolutions.com/.../api-careers-job-listing.php |
| Zycus | Product/SaaS | Talismatic | needs module |  |  | zycus.talismatic.com/jobs |
| Alorica | BPO/KPO | - | blocked |  |  | 403 on alorica.com/careers |
| Exela Technologies | BPO/KPO | - | blocked |  |  | xbpglobal.com browser challenge |
| Alvarez & Marsal | Consulting | - | blocked |  |  | 403 Access Denied |
| Arthur D. Little | Consulting | icims | blocked |  |  | experienced-careers-adlittle.icims.com linked from adlittle.com; node fetch fails twice (curl gets 301); retry from another network |
| McKinsey & Company | Consulting | - | blocked |  |  | mckinsey.com refuses the connection (HTTP/2 protocol error / no response) |
| eInfochips | ER&D | - | blocked |  |  | 403 Access Denied on einfochips.com |
| Apexon | Mid-tier IT | - | blocked |  |  | 403 on apexon.com/careers |
| Successive Technologies | Mid-tier IT | - | blocked |  |  | 'Checking your browser' challenge |
| UST | Mid-tier IT | ust (module exists) | blocked |  |  | www.ust.com token endpoint 403 (Cloudflare) from this host |
| Servify | Product/SaaS | - | blocked |  |  | 'Checking your browser' challenge |
| SirionLabs | Product/SaaS | - | blocked |  |  | 403 Access Denied |
| Infinx | BPO/KPO | jazzhr | not added | 15 | 0 | infinx.applytojob.com live (15), all Remote/US |
| Integreon | BPO/KPO | icims | not added | 12 | 0 | careers-integreon.icims.com live (12) but US/MX only |
| Omega Healthcare | BPO/KPO | oraclecloud | not added |  |  | Oracle sites CX_2001 (Philippines, 855) and CX_1001 (US, 76) only; no India site found |
| Ventra Health | BPO/KPO | icims | not added | 13 | 0 | careers-ventrahealth.icims.com live (13) but 0 India |
| Analysys Mason | Consulting | smartrecruiters | not added | 39 | 0 | AnalysysMason1 board live (39) but 0 India postings |
| Roland Berger | Consulting | smartrecruiters | not added | 215 | 0 | RolandBerger board live (215) but 0 India postings |
| Allied Digital Services | Mid-tier IT | peoplestrong | not added |  |  | careers-allieddigital.peoplestrong.com live but 0 jobs at test time |
| Xebia | Mid-tier IT | greenhouse/recruitee | not added | 48 | 0 | xebiaapac greenhouse 0 jobs; xebiacareers recruitee 48 jobs, 0 India |
| FarEye | Product/SaaS | darwinbox | not added |  |  | fareye.darwinbox.in candidate API answers HTTP 500 |
| Plivo | Product/SaaS | lever | not added |  |  | lever 'plivo' returns 0 postings |
| Wingify | Product/SaaS | keka | not added |  |  | wingify.keka.com has no org id (portal off); no embed id on wingify.com |
| Zoho APAC | Product/SaaS | zohorecruit | not added | 2 | 0 | zohoapac.zohorecruit.in = 2 Thailand roles; main Zoho board already in providers.json |
| Mu Sigma | Analytics | - | no board |  |  | HubSpot form only |
| Polestar Analytics | Analytics | - | no board |  |  |  |
| TheMathCompany | Analytics | - | no board |  |  |  |
| Altruist Technologies | BPO/KPO | - | no board |  |  | careers 404 |
| Cogent E-Services | BPO/KPO | - | no board |  |  | Shopify page, no ATS |
| Cotiviti | BPO/KPO | - | no board |  |  | careers.cotiviti.com does not resolve |
| Episource | BPO/KPO | - | no board |  |  | TLS certificate expired |
| iEnergizer | BPO/KPO | - | no board |  |  | careers 404 |
| Lumina Datamatics | BPO/KPO | - | no board |  |  | email only |
| Quatrro | BPO/KPO | - | no board |  |  | careers 404 |
| Startek | BPO/KPO | - | no board |  |  |  |
| TaskUs | BPO/KPO | - | no board |  |  | apply via form |
| TeamLease | BPO/KPO | - | no board |  |  | careers 500 |
| TresVista | BPO/KPO | - | no board |  |  |  |
| Netscribes | Consulting | - | no board |  |  |  |
| Praxis Global Alliance | Consulting | - | no board |  |  | careers 404 |
| Primus Partners | Consulting | - | no board |  |  |  |
| Synpulse | Consulting | - | no board |  |  |  |
| Technopak | Consulting | - | no board |  |  | careers 404 |
| ACL Digital | ER&D | - | no board |  |  | careers page script error, no ATS seen |
| Alten India | ER&D | - | no board |  |  | alten.in parked; Alten India runs as Calsoft |
| Embitel Technologies | ER&D | - | no board |  |  |  |
| Expleo | ER&D | - | no board | 49 | 0 | expleo.com returns 502 |
| Mobiveil | ER&D | - | no board |  |  | careers 404 |
| Neurealm (ex-Ignitarium) | ER&D | - | no board |  |  | Ignitarium rebranded; form only |
| Saankhya Labs | ER&D | - | no board |  |  | careers 404 |
| Sankalp Semiconductor | ER&D | - | no board |  |  | site redirects to a lander page |
| Accion Labs | Mid-tier IT | - | no board |  |  | HubSpot form only |
| Bitwise | Mid-tier IT | - | no board |  |  |  |
| Datamatics | Mid-tier IT | - | no board |  |  | job-openings page lists cities only, apply by form |
| Inspirisys Solutions | Mid-tier IT | - | no board |  |  |  |
| Kellton | Mid-tier IT | - | no board |  |  | job-list page has no postings/ATS |
| Mindfire Solutions | Mid-tier IT | - | no board |  |  | careers 404 |
| NeoSOFT | Mid-tier IT | - | no board |  |  |  |
| Nihilent | Mid-tier IT | - | no board |  |  |  |
| Nineleaps | Mid-tier IT | - | no board |  |  | TLS certificate name mismatch |
| Nous Infosystems | Mid-tier IT | - | no board |  |  | rebranded Artizent; no ATS |
| QBurst | Mid-tier IT | - | no board |  |  |  |
| Quinnox | Mid-tier IT | - | no board |  |  |  |
| Saksoft | Mid-tier IT | - | no board |  |  | TLS certificate invalid on saksoft.com |
| Searce | Mid-tier IT | - | no board |  |  | #open-positions anchor has no listings |
| ValueLabs | Mid-tier IT | - | no board |  |  |  |
| Aurionpro Solutions | Product/SaaS | - | no board |  |  | 504 on careers |
| Capillary Technologies | Product/SaaS | - | no board |  |  | HubSpot form only |
| Eka Software | Product/SaaS | - | no board |  |  | TLS certificate expired on ekaplus.com |
| Engati | Product/SaaS | - | no board |  |  | careers 404 |
| Fyle | Product/SaaS | - | no board |  |  | now Sage Expense Management |
| Gupshup | Product/SaaS | - | no board |  |  |  |
| Hubilo | Product/SaaS | - | no board |  |  | hubilo.com now redirects to virtualpro.com |
| Knowlarity | Product/SaaS | - | no board |  |  |  |
| Krutrim | Product/SaaS | - | no board |  |  | olakrutrim.com/careers redirects to cloud sign-in |
| Leena AI | Product/SaaS | - | no board |  |  |  |
| M2P Fintech | Product/SaaS | - | no board |  |  | careers.m2pfintech.com static page |
| Manthan | Product/SaaS | - | no board |  |  | apply via contact form |
| MapmyIndia | Product/SaaS | - | no board |  |  |  |
| Netcore Cloud | Product/SaaS | - | no board |  |  | netcore.ai/careers-list has no ATS |
| Salesken | Product/SaaS | - | no board |  |  | careers 404 |
| Unbxd | Product/SaaS | - | no board |  |  | merged into Netcore (netcoreunbxd.com 404) |
| Vue.ai | Product/SaaS | - | no board |  |  | vue.ai/careers 404 |
| Velotio Technologies | Mid-tier IT | workable | skipped |  |  | Workable (skip per brief) |
| Agilisium | Analytics | zohorecruit | duplicate |  |  | exists as 'Agilisium' in providers.json |
| Fractal | Analytics | workday | duplicate |  |  | exists as 'Fractal' in providers.json |
| LatentView | Analytics | darwinbox | duplicate |  |  | exists as 'LatentView Analytics' in providers.json |
| Quantiphi | Analytics | workday | duplicate |  |  | exists as 'Quantiphi' in providers.json |
| Tiger Analytics | Analytics | workable | duplicate |  |  | exists as 'Tiger Analytics' in providers.json |
| Tredence | Analytics | ripplehire | duplicate |  |  | exists as 'Tredence' in providers.json |
| CRISIL | BPO/KPO | zwayam | duplicate | 604 | 562 | verified live, but same Zwayam tenant already in seeder-bfsi batch |
| eClerx | BPO/KPO | oraclecloud | duplicate | 304 | 304 | verified live, but same Oracle site already in seeder-listed/batch-listed-entries.json |
| EXL | BPO/KPO | oraclecloud | duplicate |  |  | exists as 'EXL' in providers.json |
| Firstsource | BPO/KPO | successfactors | duplicate |  |  | exists as 'Firstsource' in providers.json |
| Genpact | BPO/KPO | workday | duplicate |  |  | exists as 'Genpact' in providers.json |
| IKS Health | BPO/KPO | oraclecloud | duplicate | 8 | 8 | verified live, but same Oracle site already in seeder-listed/batch-listed-entries.json |
| Infopro Learning | BPO/KPO | recruitee | duplicate |  |  | exists as 'Infopro Learning' in providers.json |
| Infosys BPM | BPO/KPO | infosys | duplicate |  |  | exists as 'Infosys' in providers.json |
| Sutherland | BPO/KPO | smartrecruiters | duplicate |  |  | exists as 'Sutherland' in providers.json |
| Tech Mahindra BPS | BPO/KPO | tech-mahindra | duplicate |  |  | exists as 'Tech Mahindra' in providers.json |
| Wipro | BPO/KPO | successfactors | duplicate |  |  | exists as 'Wipro' in providers.json |
| WNS | BPO/KPO | smartrecruiters | duplicate |  |  | exists as 'WNS' in providers.json |
| Accenture | Consulting | accenture | duplicate |  |  | exists as 'Accenture' in providers.json |
| Boston Consulting Group | Consulting | phenom | duplicate |  |  | exists as 'Boston Consulting Group' in providers.json |
| Capgemini | Consulting | capgemini | duplicate |  |  | exists as 'Capgemini' in providers.json |
| Deloitte India | Consulting | successfactors | duplicate |  |  | exists as 'Deloitte' in providers.json |
| EY GDS / EY India | Consulting | successfactors | duplicate |  |  | exists as 'EY' in providers.json |
| Gartner | Consulting | workday | duplicate |  |  | exists as 'Gartner' in providers.json |
| KPMG Delivery Network India | Consulting | oraclecloud | duplicate |  |  | exists as 'KPMG Delivery Network India' in providers.json |
| KPMG Global Services | Consulting | oraclecloud | duplicate |  |  | exists as 'KPMG Global Services' in providers.json |
| Protiviti India | Consulting | workday | duplicate |  |  | exists as 'Protiviti' in providers.json |
| PwC (global/AC) | Consulting | workday | duplicate |  |  | exists as 'PwC' in providers.json |
| Redseer | Consulting | zohorecruit | duplicate |  |  | exists as 'Redseer Strategy Consultants' in providers.json |
| Sattva Consulting | Consulting | kula | duplicate |  |  | exists as 'Sattva Consulting' in providers.json |
| ZS Associates | Consulting | jibeapply | duplicate |  |  | exists as 'ZS Associates' in providers.json |
| Cyient | ER&D | zwayam | duplicate |  |  | exists as 'Cyient' in providers.json |
| Cyient DLM | ER&D | zwayam | duplicate |  |  | name-prefix match with Cyient (zwayam) in providers.json; not verified separately |
| KPIT | ER&D | kpit | duplicate |  |  | exists as 'KPIT' in providers.json |
| L&T Technology Services | ER&D | sensehq | duplicate |  |  | exists as 'L&T Technology Services' in providers.json |
| MosChip Technologies | ER&D | keka | duplicate |  |  | exists as 'MosChip' in seeder-listed/batch-listed-entries.json |
| Quest Global | ER&D | phenom | duplicate |  |  | exists as 'Quest Global' in providers.json |
| Sasken | ER&D | hirewand | duplicate |  |  | exists as 'Sasken Technologies' in providers.json |
| Tata Elxsi | ER&D | tata-elxsi | duplicate |  |  | exists as 'Tata Elxsi' in providers.json |
| Tata Technologies | ER&D | ripplehire | duplicate |  |  | exists as 'Tata Technologies' in providers.json |
| Tejas Networks | ER&D | oraclecloud | duplicate |  |  | exists as 'Tejas Networks' in seeder-listed/batch-listed-entries.json |
| 3i Infotech | Mid-tier IT | peoplestrong | duplicate |  |  | exists as '3i Infotech' in providers.json |
| Altimetrik | Mid-tier IT | ripplehire | duplicate |  |  | exists as 'Altimetrik' in providers.json |
| Bahwan CyberTek | Mid-tier IT | ripplehire | duplicate |  |  | exists as 'Bahwan CyberTek' in providers.json |
| Birlasoft | Mid-tier IT | successfactors | duplicate |  |  | exists as 'Birlasoft' in providers.json |
| Brillio | Mid-tier IT | brillio | duplicate |  |  | exists as 'Brillio' in providers.json |
| Cigniti Technologies | Mid-tier IT | zwayam | duplicate |  |  | acquired; cigniti.com careers links careers.coforge.com (Coforge already in providers.json) |
| CitiusTech | Mid-tier IT | ripplehire | duplicate |  |  | exists as 'CitiusTech' in providers.json |
| Coforge | Mid-tier IT | zwayam | duplicate |  |  | exists as 'Coforge' in providers.json |
| Encora | Mid-tier IT | zwayam | duplicate |  |  | acquired; encora.com redirects to coforge.com (Coforge already in providers.json) |
| GlobalLogic | Mid-tier IT | globallogic | duplicate |  |  | exists as 'GlobalLogic' in providers.json |
| Happiest Minds | Mid-tier IT | zwayam | duplicate |  |  | exists as 'Happiest Minds' in providers.json |
| Hexaware | Mid-tier IT | oraclecloud | duplicate |  |  | exists as 'Hexaware Technologies' in providers.json |
| Infogain | Mid-tier IT | infogain | duplicate |  |  | exists as 'Infogain' in providers.json |
| ITC Infotech | Mid-tier IT | zwayam | duplicate |  |  | exists as 'ITC Infotech' in providers.json |
| LTIMindtree | Mid-tier IT | ripplehire | duplicate |  |  | exists as 'LTIMindtree' in providers.json |
| Mastek | Mid-tier IT | successfactors | duplicate |  |  | exists as 'Mastek' in providers.json |
| Mindsprint | Mid-tier IT | darwinbox | duplicate |  |  | exists as 'Mindsprint' in providers.json |
| Mphasis | Mid-tier IT | ripplehire | duplicate |  |  | exists as 'Mphasis' in providers.json |
| Nagarro | Mid-tier IT | smartrecruiters | duplicate |  |  | exists as 'Nagarro' in providers.json |
| Ness Digital Engineering | Mid-tier IT | jobvite | duplicate |  |  | exists as 'Ness Digital Engineering' in providers.json |
| Persistent Systems | Mid-tier IT | zwayam | duplicate |  |  | exists as 'Persistent Systems' in providers.json |
| SLK Software | Mid-tier IT | ripplehire | duplicate |  |  | acquired; slksoftware.com redirects to altimetrik.com (Altimetrik already in providers.json) |
| Sonata Software | Mid-tier IT | darwinbox | duplicate |  |  | exists as 'Sonata Software' in providers.json |
| Tata Communications | Mid-tier IT | spire2grow | duplicate |  |  | exists as 'Tata Communications' in seeder-listed/batch-listed-entries.json |
| Thoughtworks | Mid-tier IT | greenhouse | duplicate |  |  | exists as 'Thoughtworks' in providers.json |
| Virtusa | Mid-tier IT | phenom | duplicate |  |  | exists as 'Virtusa' in providers.json |
| Xoriant | Mid-tier IT | phenom | duplicate |  |  | exists as 'Xoriant' in providers.json |
| Zensar | Mid-tier IT | oraclecloud | duplicate |  |  | exists as 'Zensar' in providers.json |
| Amagi | Product/SaaS | mynexthire | duplicate |  |  | exists as 'Amagi' in providers.json |
| Atlan | Product/SaaS | ashby | duplicate |  |  | exists as 'Atlan' in providers.json |
| BrowserStack | Product/SaaS | workday | duplicate |  |  | exists as 'BrowserStack' in providers.json |
| CleverTap | Product/SaaS | kula | duplicate |  |  | exists as 'CleverTap' in providers.json |
| Crayon Data | Product/SaaS | zohorecruit | duplicate |  |  | exists as 'Crayon Data' in providers.json |
| Darwinbox | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Darwinbox' in providers.json |
| Druva | Product/SaaS | greenhouse | duplicate |  |  | exists as 'Druva' in providers.json |
| Exotel | Product/SaaS | trakstar | duplicate |  |  | exists as 'Exotel' in providers.json |
| Freshworks | Product/SaaS | smartrecruiters | duplicate |  |  | exists as 'Freshworks' in providers.json |
| Haptik | Product/SaaS | freshteam | duplicate |  |  | exists as 'Haptik' in providers.json |
| Hasura | Product/SaaS | gem | duplicate |  |  | exists as 'Hasura' in providers.json |
| Hevo Data | Product/SaaS | lever | duplicate |  |  | exists as 'Hevo Data' in providers.json |
| HighRadius | Product/SaaS | greenhouse | duplicate |  |  | exists as 'HighRadius' in providers.json |
| Icertis | Product/SaaS | oraclecloud | duplicate |  |  | exists as 'Icertis' in providers.json |
| Increff | Product/SaaS | zohorecruit | duplicate |  |  | exists as 'Increff' in providers.json |
| IndiaMART | Product/SaaS | klimb | duplicate |  |  | exists as 'IndiaMART' in providers.json |
| Info Edge | Product/SaaS | zwayam | duplicate |  |  | exists as 'Info Edge' in providers.json |
| InMobi | Product/SaaS | greenhouse | duplicate |  |  | exists as 'InMobi' in providers.json |
| Innovaccer | Product/SaaS | workable | duplicate |  |  | exists as 'Innovaccer' in providers.json |
| Kapture CX | Product/SaaS | keka | duplicate | 28 | 28 | verified live, but same keka tenant already in providers.json as 'Kapture CRM' |
| Keka | Product/SaaS | keka | duplicate |  |  | exists as 'Keka' in providers.json |
| Kore.ai | Product/SaaS | rippling | duplicate |  |  | exists as 'Kore.ai' in seeder-startup-batch/batch-startups-entries.json |
| LeadSquared | Product/SaaS | darwinbox | duplicate |  |  | exists as 'LeadSquared' in providers.json |
| Lentra | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Lentra' in providers.json |
| Locus | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Locus' in providers.json |
| Mindtickle | Product/SaaS | lever | duplicate |  |  | exists as 'Mindtickle' in providers.json |
| MoEngage | Product/SaaS | trakstar | duplicate |  |  | exists as 'MoEngage' in providers.json |
| Nucleus Software | Product/SaaS | zohorecruit | duplicate | 17 | 8 | verified live, but same board already in seeder-listed/batch-listed-entries.json |
| Observe.AI | Product/SaaS | greenhouse | duplicate |  |  | exists as 'Observe.AI' in providers.json |
| Perfios | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Perfios' in providers.json |
| Postman | Product/SaaS | workday | duplicate |  |  | exists as 'Postman' in providers.json |
| Quick Heal | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Quick Heal Technologies' in providers.json |
| Ramco Systems | Product/SaaS | ramco | duplicate |  |  | exists as 'Ramco Systems' in providers.json |
| RateGain | Product/SaaS | darwinbox | duplicate |  |  | exists as 'RateGain' in seeder-listed/batch-listed-entries.json |
| Rocketlane | Product/SaaS | kula | duplicate |  |  | exists as 'Rocketlane' in providers.json |
| Route Mobile | Product/SaaS | phenom | duplicate |  |  | exists as 'Route Mobile' in providers.json |
| Sarvam AI | Product/SaaS | ashby | duplicate |  |  | exists as 'Sarvam AI' in providers.json |
| Scrut Automation | Product/SaaS | keka | duplicate |  |  | exists as 'Scrut Automation' in seeder-startup-batch/batch-startups-entries.json |
| Shiprocket | Product/SaaS | shiprocket | duplicate |  |  | exists as 'Shiprocket' in providers.json |
| Signzy | Product/SaaS | keka | duplicate |  |  | exists as 'Signzy' in providers.json |
| SpotDraft | Product/SaaS | ashby | duplicate |  |  | exists as 'SpotDraft' in seeder-startup-batch/batch-startups-entries.json |
| Sprinklr | Product/SaaS | workday | duplicate |  |  | exists as 'Sprinklr' in providers.json |
| Sprinto | Product/SaaS | lever | duplicate |  |  | exists as 'Sprinto' in providers.json |
| Subex | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Subex' in providers.json |
| Tanla Platforms | Product/SaaS | tanla | duplicate |  |  | exists as 'Tanla Platforms' in providers.json |
| Tekion | Product/SaaS | ashby | duplicate |  |  | exists as 'Tekion' in providers.json |
| Uniphore | Product/SaaS | workday | duplicate |  |  | exists as 'Uniphore' in providers.json |
| upGrad | Product/SaaS | darwinbox | duplicate |  |  | exists as 'upGrad' in providers.json |
| Vymo | Product/SaaS | darwinbox | duplicate |  |  | exists as 'Vymo' in providers.json |
| WebEngage | Product/SaaS | sensehq | duplicate |  |  | exists as 'WebEngage' in providers.json |
| Whatfix | Product/SaaS | trakstar | duplicate |  |  | exists as 'Whatfix' in providers.json |
| Yellow.ai | Product/SaaS | zohorecruit | duplicate |  |  | exists as 'Yellow.ai' in providers.json |
| Zenoti | Product/SaaS | greenhouse | duplicate |  |  | exists as 'Zenoti' in providers.json |
| Zeta | Product/SaaS | lever | duplicate |  |  | exists as 'Zeta' in providers.json |
| Zluri | Product/SaaS | keka | duplicate |  |  | exists as 'Zluri' in providers.json |
| Zoho | Product/SaaS | zohorecruit | duplicate |  |  | exists as 'Zoho' in providers.json |
| Zuddl | Product/SaaS | keka | duplicate |  |  | exists as 'Zuddl' in providers.json |
