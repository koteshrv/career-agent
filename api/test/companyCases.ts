/** [raw company, company_base()] rows shared by the JS and SQL normaliser tests. */
export const COMPANY_CASES: Array<[string, string]> = [
  // name repeated as the tag
  ['Cisco (cisco)', 'Cisco'], ['Citi (citi)', 'Citi'], ['Pwc (pwc)', 'Pwc'], ['Hpe (hpe)', 'Hpe'], ['ICON (icon)', 'ICON'],
  ['Amgen (AMGEN)', 'Amgen'], ['Indiamart (India)', 'Indiamart'],
  ['Lehigh Valley Health Network (LVHN)', 'Lehigh Valley Health Network'], ['Acme (AB)', 'Acme (AB)'],
  // hosts and URLs
  ['TJX (jobs.tjx.com)', 'TJX'], ['Aster DM Healthcare (hcdt.fa.us2.oraclecloud.com/hcmui/candidateexperience/en/sites/cx_1)', 'Aster DM Healthcare'],
  ['IHCL (IHCL/Taj)', 'IHCL'],
  // slugs and codes
  ['Epyc (CLH-CA)', 'Epyc'], ['Brillio (brillio-2)', 'Brillio'], ['Hcwx (CX_3001)', 'Hcwx'], ['Rhe (R1111)', 'Rhe'], ['Acme (2023)', 'Acme'],
  // careers sites and boards
  ['Pwc (Nonpublic Postings)', 'Pwc'], ['Pwc (Crm Experienced Careers Site)', 'Pwc'], ['Accel (portfolio)', 'Accel'],
  ['Aviva Investors (External)', 'Aviva Investors'], ['Medtronic (Redeploymentmedtroniccareers)', 'Medtronic'],
  ['Ferguson (Ferguson Experienced)', 'Ferguson'], ['Acme (Jobs)', 'Acme'],
  // meaningful brackets stay
  ['Acme (India)', 'Acme (India)'], ['UnitedHealth Group (Optum)', 'UnitedHealth Group (Optum)'],
  ['RTX (Collins Aerospace)', 'RTX (Collins Aerospace)'], ['Plus (US)', 'Plus (US)'], ['Tata (TCS)', 'Tata (TCS)'],
  ['Acme (Externalities Group)', 'Acme'], // careers-site word inside a word: known false positive, kept simple
  // nothing to strip
  ['Cisco', 'Cisco'], ['  Cisco  ', 'Cisco'], ['(cisco)', '(cisco)'], ['A (B) C', 'A (B) C'], ['Acme (x))', 'Acme (x))'], ['Acme (x) (y)', 'Acme (x) (y)'], ['', ''],
];
