# GCC batch: large India employers

Each board got one live `node sources/bridge.mjs '<entry>'` run, one company at a time, with a pause of at least 2 s between companies. The India count matches "India" as a word or an Indian city name, never bare "IN". Where a facet or location scope was applied, every returned row is India-scoped; rows that read "N Locations" are counted in the total but do not name a city.

**Tried 57 · added 26 · blocked 9 · no board 17 · duplicate 5**

The verified entries are in `batch-gcc-entries.json`. `providers.json` is not edited; the lead merges it.

## Target list

| Company | ATS | Entry added? | India jobs returned | Notes |
|---|---|---|---|---|
| Agoda | Greenhouse agoda (behind the careersatagoda.com WordPress front) | yes | 12 of 324 (global; Greenhouse has no location scope) | token confirmed by resolving a careersatagoda.com job id |
| AMD | Jibe (iCIMS) careers.amd.com | yes | 218 | ?country=India |
| Booking.com (Booking Holdings) | Jibe (iCIMS) jobs.booking.com | yes | 29 | ?country=India (Bengaluru centre) |
| eBay | Phenom jobs.ebayinc.com | yes | 87 | selectedFields country India |
| Expedia Group | Workday expedia.wd108/search | yes | 17 of 19 (the other 2 are "2 Locations" rows) | India location ids (no country facet on this tenant) |
| Ford (FBS / FTDC) | Radancy careers.ford.com | yes | 9 of 884 (global, unscoped) | weak India share; FBS Chennai hiring is mostly not on this board |
| Lloyds Technology Centre | Workday lbg.wd3/lloyds_technology_centre | yes | 48 (Hyderabad) | India-only site on the LBG tenant, found from a posting apply link (the main lbg_Careers site is UK only) |
| PepsiCo (PGCS Hyderabad) | Jibe (iCIMS) pepsicojobs.com | yes | 230 | ?country=India |
| Procter & Gamble | Phenom pgcareers.com | yes | 37 | selectedFields country India |
| Sanofi | Radancy jobs.sanofi.com | yes | 81 of 972 (global, unscoped) | Hyderabad hub; location strings start with a literal "Location: " |
| Volvo Group India | SuccessFactors RMK jobs.volvogroup.com | yes | 23 (Bengaluru + Hosakote) | sfLocation India |
| Bank of America | custom AEM servlet (careers.bankofamerica.com) + Workday ghr/lateral-us | no | 0 | no board: Workday lateral-us has 1,943 jobs, all US (no India locations); the careers site's own JSON servlet has no provider |
| Continental | custom (jobs.continental.com, TYPO3 tx_conjobs) | no | - | no board: custom site, no supported ATS |
| CVS Health | Phenom jobs.cvshealth.com | no | 0 | the board works but returned 0 jobs for country India |
| Elevance Health (Carelon) | Workday elevancehealth.wd1/ANT | no | 0 | no India board: ANT is US only; carelon.com careers links to the same board |
| Home Depot India | Workday homedepot.wd5/CareerDepot | no | 0 | no India board: CareerDepot is US only (980 jobs, no India); homedepot.com India careers page returns 403 |
| Hyundai Motor India Engineering | none | no | - | no board: HMIE hires by email; no ATS found |
| ICICI Bank | custom (careers.icici.bank.in React SPA) | no | - | no board, again: custom SPA, no supported ATS |
| Kroger (KTD India) | Oracle HCM eluq/CX_2001 (krogerfamilycareers.com) | no | 0 | no India board: CX_2001 has 11,452 jobs, no India location facet; no separate KTD India site found |
| MediaTek | unknown (careers.mediatek.com) | no | - | no board found: careers.mediatek.com/en loops 307 to itself without browser cookies (one earlier fetch returned an unrelated Tata Motors SuccessFactors page) |
| Rolls-Royce India | custom (careers.rolls-royce.com, Vue/Investis front) | no | - | no board: custom site, no supported ATS behind it |
| Societe Generale (GSC) | Taleo socgen/sgcareers (now 302s to the custom careers.societegenerale.com) | no | - | no board: the public Taleo section redirects to a custom site the provider cannot read (run returned "fetch failed") |
| Zerodha | custom (careers.zerodha.com/api/jobs) | no | - | no board: custom JSON endpoint (1 job when checked); would need a dedicated provider |
| Zomato / Eternal (incl. Blinkit) | custom (api.zomato.com) | no | - | no board: eternal.com/careers is custom; blinkit.com/careers returns 403 |
| ADP India | unknown | no | - | blocked: jobs.adp.com serves a Cloudflare challenge |
| Akamai | unknown | no | - | blocked: akamai.com/careers returns 403 |
| McKinsey | unknown | no | - | blocked: mckinsey.com refuses the connection (HTTP/2 stream reset, bot wall) |
| NatWest | unknown | no | - | blocked: jobs.natwestgroup.com returns 403 |
| UBS | unknown | no | - | blocked: www.ubs.com/careers and jobs.ubs.com return 403 |
| Fidelity | Workday fil.wd3/001 | no | - | duplicate: "Fidelity International" already present (its note says Fidelity Investments/FMR is 403-walled) |
| Juniper Networks (HPE) | Phenom careers.hpe.com/juniper | no | - | duplicate: careers.juniper.net now redirects to HPE careers, which the existing "Hewlett Packard Enterprise" Workday entry already covers |
| Lowe's | Phenom talent.lowes.com | no | - | duplicate: already present |
| Nike | Workday nike.wd1/nke | no | - | duplicate: already present |
| Target / Walmart / JPMorgan | - | no | - | duplicate: already present (checked, not re-added) |

## Extra India GCCs found missing

| Company | ATS | Entry added? | India jobs returned | Notes |
|---|---|---|---|---|
| Abbott | Phenom jobs.abbott | yes | 199 | selectedFields country India |
| Amadeus | Workday amadeus.wd502/jobs | yes | 22 (Bengaluru) | locationCountry India |
| Amgen | Radancy careers.amgen.com | yes | 621 of 1,513 (global, unscoped) | Hyderabad AIIC |
| Bristol Myers Squibb | Workday bristolmyerssquibb.wd5/BMS | yes | 47 (43 name an Indian city; the rest are "N Locations" rows) | locationHierarchy2 India |
| Chevron | Radancy careers.chevron.com | yes | 37 of 145 (global, unscoped) | the provider cannot scope Radancy by location; chevron.eightfold.ai/careers returns 404 |
| Colgate-Palmolive | SuccessFactors jobs.colgate.com | yes | 54 (all IND; 51 matched a city, plus Baddi and Patna) | sfLocation India |
| Comcast | Workday comcast.wd115/Comcast_Careers | yes | 15 | India location ids (Chennai CIEC + virtual Karnataka) |
| DBS Bank | Workday dbs.wd3/DBS_Careers | yes | 460 (all India; 308 matched a big-city name, the rest are branch towns) | locationCountry India |
| Diageo | Workday diageo.wd3/Diageo_Careers | yes | 50 (45 name an Indian city; the rest are "N Locations") | Location_Country India |
| Eaton | Eightfold eaton.eightfold.ai | yes | 179 (all IND; Pune-heavy) | eightfold.location India |
| ExxonMobil | SuccessFactors RMK jobs.exxonmobil.com | yes | 183 of 191 | sfLocation India; the fuzzy location search lets 8 non-India rows through |
| Johnson & Johnson | Workday jj.wd5/JJ | yes | 96 (77 name an Indian city; the rest are "N Locations") | 15 India city location ids (no country facet) |
| Marriott International | Oracle HCM ejwl/CX | yes | 1,496 (1,494 India; 2 multi-location rows also list Tokyo/Singapore) | locationId India; mostly hotel roles plus the Hyderabad tech accelerator |
| Sabre | Workday sabre.wd1/SabreJobs | yes | 41 (Bengaluru) | locationCountry India |
| Stryker | Workday stryker.wd1/StrykerCareers | yes | 85 (78 name an Indian city; the rest are "N Locations") | Location_Country India |
| John Deere | unknown | no | - | no board found: deere.com/careers links no ATS host in its HTML |
| Lenovo | Avature jobs.lenovo.com | no | 0 | the list has no location field and the first 304 rows were China/US; a 200-page run failed partway with a refused redirect |
| Novo Nordisk | legacy SuccessFactors career2.successfactors.eu (novonordisk) | no | - | no supported board: the public list is the custom novonordisk.com page over the legacy SF career2 portal, which the RMK/CSB provider cannot read |
| Verizon | custom (mycareer.verizon.com) | no | - | no board: custom site, no supported ATS |
| BNP Paribas (ISPL) | unknown | no | - | blocked: group.bnpparibas careers returns 403 |
| McDonald's | unknown | no | - | blocked: careers.mcdonalds.com returns 403 |
| MSD / Merck | unknown | no | - | blocked: jobs.merck.com answers "This Website is not available in your country" |
| Nestle | unknown | no | - | blocked: nestle.com/jobs returns 403 |

## Caveats for the merge

- **Radancy entries are global and unscoped:** Ford, Sanofi, Amgen and Chevron. `radancy.mjs` drops any location path, so these cannot be scoped. The same applies to Agoda on Greenhouse. Ford's India share is small (9 of 884).
- **Workday entries scoped by location ids:** Expedia, Comcast and J&J have no country facet, so they are scoped by city/location ids. J&J pins the 15 India city ids present today, so a new India city will be missed until its id is added.
- **ExxonMobil:** the SuccessFactors `sfLocation` search is fuzzy and let 8 of 191 non-India rows through.
- **Not investigated (no time spent):** Harman (careers.harman.com does not resolve), Ameriprise (TLS hostname mismatch), AB InBev (careers page 404), Mondelez, Broadridge, Stellantis, STMicro, Seagate, Baxter, Hitachi.
