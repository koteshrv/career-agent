/**
 * Sector taxonomy and classification rules for job search.
 * Derived data stored in Meilisearch, not in Postgres.
 */

export interface SectorDefinition {
  id: string;
  label: string;
}

export const SECTORS: readonly SectorDefinition[] = [
  { id: 'government', label: 'Government' },
  { id: 'defence', label: 'Defence' },
  { id: 'banking', label: 'Banking' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'pharma', label: 'Pharma' },
  { id: 'healthcare', label: 'Healthcare' },
  { id: 'education', label: 'Education' },
] as const;

export type SectorId = (typeof SECTORS)[number]['id'];

export const SECTOR_IDS: ReadonlySet<string> = new Set(SECTORS.map((s) => s.id));

export function isValidSectorId(id: string): boolean {
  return SECTOR_IDS.has(id.toLowerCase());
}

export interface SectorDetectInput {
  title?: string | null;
  company?: string | null;
  skills?: string[] | null;
  desc?: string | null;
}

// Bounded desc length to scan
const MAX_DESC_CHARS = 3000;

// General IT/consulting/staffing words that indicate private commercial vendors
const RE_TECH_VENDOR = /\b(solutions|consulting|technologies|systems|services|software|staffing|recruitment|outsourcing)\b/i;

// 1. GOVERNMENT
const RE_GOVT_POSITIVE_COMPANY = /\b(government|govt|ministry of|department of|city of|county of|state of|town of|borough of|village of|municipality of|municipal corporation|public service commission|staff selection commission|upsc|spsc|govtech|employment news|c-dac|centre for development of advanced computing|national disaster management authority|transport for nsw|auckland council)\b/i;
const RE_INDIAN_PSU = /\b(ongc|bhel|bharat heavy electricals|ntpc|national thermal power|iocl|indian oil|bpcl|bharat petroleum|hpcl|hindustan petroleum|gail|gas authority of india|coal india|bharat electronics|hindustan aeronautics|power grid corporation|powergrid|nhpc|nmdc|oil india|irctc|rvnl|rites|nbcc)\b/i;
const RE_GOVT_NEGATIVE = /\b(solutions|consulting|technologies|systems|services|software|staffing|pizza|school|university|college|hospital|clinic|health system|food bank|library)\b/i;
const RE_GOVT_TITLE = /\b(sarkari|upsc|staff selection commission|public service commission|ministry of [a-z]+|department of [a-z]+)\b/i;

// 2. DEFENCE
const RE_DEFENCE_CONTRACTORS = /\b(lockheed martin|boeing|northrop grumman|general dynamics|raytheon|rtx|collins aerospace|pratt & whitney|bae systems|l3harris|thales|saab|leonardo|elbit systems|airbus|rolls-royce|ge aerospace|albers aerospace|isar aerospace|venus aerospace|acutec precision aerospace|sekisui aerospace|okulo aerospace|gkn aerospace|redwire defense|sigma defense|intracom defense)\b/i;
const RE_DEFENCE_WORDS = /\b(defence|defense|aerospace)\b/i;
const RE_DEFENCE_BRANCHES = /\b(indian army|indian air force|indian navy|armed forces|drdo|defence research and development organisation|department of defense|us air force|us navy|us army|marine corps|coast guard)\b/i;
const RE_DEFENCE_NEGATIVE = /\b(defence academy|defense attorney|criminal defense|cyber defence|cyber defense|animal legal defense|pizza)\b/i;

// 3. BANKING
const RE_BANK_WORDS = /\b(bank|banking|bancorp|banco|banque|credit union|building society)\b/i;
const RE_BANK_MAJOR = /\b(citi|citigroup|goldman sachs|morgan stanley|barclays|hsbc|standard chartered|jpmorgan|jp morgan|wells fargo|bank of america|ubs|bnp paribas|societe generale|mufg|smbc|mizuho|natwest|santander|deutsche bank|scotiabank|bmo|cibc|rbc|td bank)\b/i;
const RE_BANK_INDIA = /\b(kotak mahindra|axis bank|idfc first|au small finance|equitas small finance|hdfc bank|yes bank|dbs bank|state bank of india|\bsbi\b|icici bank|punjab national bank|bank of baroda|canara bank|union bank of india|indusind bank|federal bank|rbl bank|bandhan bank|karur vysya|south indian bank|ujjivan small finance|ibps)\b/i;
const RE_BANK_EXCLUSIONS = /\b(food|blood|tissue|eye|sperm|seed|bottle|data|memory|power)\s+bank\b/i;
const RE_BANK_NOT_BANKS = /\b(citiustech|citizen|foundation capital|blood bank|food bank)\b/i;

// 4. INSURANCE
const RE_INSURANCE_WORDS = /\b(insurance|reinsurance|underwriting|life insurance|general insurance|health insurance)\b/i;
const RE_ASSURANCE_VALID = /(?<!quality\s+|software\s+)\bassurance\b/i;
const RE_INSURANCE_CARRIERS = /\b(allianz|metlife|prudential|travelers|allstate|progressive|state farm|chubb|swiss re|munich re|acko|life insurance corporation|\blic\b|tata aig|bajaj allianz|hdfc ergo|hdfc life|max life|star health|new york life|erie insurance|liberty mutual|generali|niva bupa|universal sompo|manipalcigna|bharti axa|reliance general insurance|digit insurance|edelweiss life|plum insurance|auto-owners insurance)\b/i;
const RE_INSURANCE_NEGATIVE_COMPANIES = /\b(capgemini|accenture|cognizant|infosys|tcs|wipro|progressive leasing)\b/i;

// 5. PHARMA
const RE_PHARMA_WORDS = /\b(pharma|pharmaceutical|pharmaceuticals|biotech|biotechnology|therapeutics|biosciences|lifesciences|life sciences)\b/i;
const RE_PHARMA_LEADERS = /\b(pfizer|novartis|roche|astrazeneca|sanofi|gsk|glaxosmithkline|merck|abbvie|eli lilly|bristol myers squibb|bms|amgen|gilead|moderna|regeneron|biogen|sun pharma|dr\.?\s*reddy|cipla|lupin|aurobindo|torrent pharma|zydus|biocon|mankind pharma|cadila|piramal pharma|edwards lifesciences|ucb pharma)\b/i;
const RE_PHARMA_NEGATIVE = /\b(supermarkets|grocery|merck forest|consulting|recruitment|staffing|technologies|solutions|software|systems)\b/i;

// 6. HEALTHCARE
const RE_HEALTHCARE_WORDS = /\b(hospital|hospitals|clinic|clinics|health system|health network|healthcare system|healthcare|medical center|medical centre|nhs trust|nhs foundation trust|infirmary)\b/i;
const RE_HEALTHCARE_NETWORKS = /\b(kaiser permanente|mayo clinic|cleveland clinic|hca healthcare|ascension health|tenet healthcare|providence health|apollo hospitals|fortis healthcare|max healthcare|manipal hospitals|narayana health|medanta|jupiter hospital|shalby hospitals|sakra world hospital|kauvery hospital|carilion clinic|atlantic health system|st\.?\s*jude children)\b/i;
const RE_HEALTHCARE_NEGATIVE = /\b(animal|pet|veterinary|library|property management|solutions|technologies|software|staffing|consulting)\b/i;

// 7. EDUCATION
const RE_EDUCATION_WORDS = /\b(university|college|school district|public schools|school system|polytechnic|institute of technology)\b/i;
const RE_EDUCATION_SCHOOLS = /\b(harvard university|stanford university|oxford university|cambridge university|penn state university|duke university|duke careers|purdue university|vanderbilt university|ashoka university|cmr university|university of chicago|university of tennessee|university of cincinnati|baylor college of medicine|idea public schools|lansing school district|kipp public schools|rocketship public schools)\b/i;
const RE_EDUCATION_NEGATIVE = /\b(beruf mit sinn|harvard integrations|university living|solutions|consulting|technologies|systems|services|software|staffing)\b/i;

/**
 * Pure function to detect a job's sector from its company, title, skills, and description.
 * Tagging uses documented precision rules from sector research report.
 * Bounded desc scan (first 3000 chars).
 * A job gets at most ONE sector by priority order:
 * 1. Government (PSU / ministry / Sarkari / civil administration)
 * 2. Defence (aerospace / prime contractors / military)
 * 3. Banking (commercial / investment banking / lending)
 * 4. Insurance (underwriting / life / general / health carriers)
 * 5. Pharma (pharmaceuticals / biotech / therapeutics)
 * 6. Healthcare (hospitals / clinical delivery / medical systems)
 * 7. Education (universities / schools / academia)
 */
export function detectSector(input: SectorDetectInput): string | null {
  const company = (input.company ?? '').trim();
  const title = (input.title ?? '').trim();
  const desc = (input.desc ?? '').slice(0, MAX_DESC_CHARS);

  // Normalize for lookup
  const cLower = company.toLowerCase();
  const tLower = title.toLowerCase();

  // ---------------------------------------------------------------------------
  // 1. GOVERNMENT (Highest priority: PSUs, ministries, municipal/state civil bodies)
  // ---------------------------------------------------------------------------
  const isGovtNegative = RE_GOVT_NEGATIVE.test(cLower);
  if (!isGovtNegative) {
    if (RE_GOVT_POSITIVE_COMPANY.test(cLower)) {
      return 'government';
    }
    if (RE_INDIAN_PSU.test(cLower)) {
      return 'government';
    }
  }

  // Check title signals for government when company doesn't contradict
  if (!RE_TECH_VENDOR.test(cLower) && !cLower.includes('microsoft') && !cLower.includes('google') && !cLower.includes('amazon')) {
    if (RE_GOVT_TITLE.test(tLower)) {
      return 'government';
    }
  }

  // ---------------------------------------------------------------------------
  // 2. DEFENCE
  // ---------------------------------------------------------------------------
  const isDefenceNegative = RE_DEFENCE_NEGATIVE.test(cLower) || RE_DEFENCE_NEGATIVE.test(tLower);
  if (!isDefenceNegative) {
    if (RE_DEFENCE_CONTRACTORS.test(cLower)) {
      return 'defence';
    }
    if (RE_DEFENCE_BRANCHES.test(cLower) || RE_DEFENCE_BRANCHES.test(tLower)) {
      return 'defence';
    }
    if (RE_DEFENCE_WORDS.test(cLower)) {
      return 'defence';
    }
  }

  // ---------------------------------------------------------------------------
  // 3. BANKING
  // ---------------------------------------------------------------------------
  const isBankExcluded = RE_BANK_EXCLUSIONS.test(cLower) ||
    RE_BANK_EXCLUSIONS.test(tLower) ||
    RE_BANK_NOT_BANKS.test(cLower) ||
    (RE_TECH_VENDOR.test(cLower) && !cLower.includes('bank'));

  if (!isBankExcluded && !/\b(insurance|assurance)\b/.test(cLower)) {
    if (RE_BANK_MAJOR.test(cLower) || RE_BANK_INDIA.test(cLower)) {
      return 'banking';
    }
    if (RE_BANK_WORDS.test(cLower)) {
      return 'banking';
    }
    // High-precision banking title when company is financial
    if (/\b(retail banking|commercial banking|investment banking|branch banking|core banking|loan officer)\b/i.test(tLower)) {
      if (!cLower.includes('blood') && !cLower.includes('food') && !RE_TECH_VENDOR.test(cLower)) {
        return 'banking';
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. INSURANCE
  // ---------------------------------------------------------------------------
  const isInsuranceExcluded = RE_INSURANCE_NEGATIVE_COMPANIES.test(cLower) ||
    (/\b(quality assurance|software assurance|qa\b)/i.test(tLower) && !RE_INSURANCE_CARRIERS.test(cLower));

  if (!isInsuranceExcluded) {
    if (RE_INSURANCE_CARRIERS.test(cLower)) {
      return 'insurance';
    }
    if (!RE_TECH_VENDOR.test(cLower)) {
      if (RE_INSURANCE_WORDS.test(cLower)) {
        return 'insurance';
      }
      if (RE_ASSURANCE_VALID.test(cLower) && !cLower.includes('quality') && !cLower.includes('software')) {
        return 'insurance';
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. PHARMA
  // ---------------------------------------------------------------------------
  const isPharmaExcluded = RE_PHARMA_NEGATIVE.test(cLower) || /\bhospitals?\b/.test(cLower);
  if (!isPharmaExcluded) {
    if (RE_PHARMA_LEADERS.test(cLower)) {
      return 'pharma';
    }
    if (RE_PHARMA_WORDS.test(cLower)) {
      return 'pharma';
    }
  }

  // ---------------------------------------------------------------------------
  // 6. HEALTHCARE
  // ---------------------------------------------------------------------------
  const isHealthcareExcluded = RE_HEALTHCARE_NEGATIVE.test(cLower) || RE_HEALTHCARE_NEGATIVE.test(tLower);
  if (!isHealthcareExcluded) {
    if (RE_HEALTHCARE_NETWORKS.test(cLower)) {
      return 'healthcare';
    }
    if (RE_HEALTHCARE_WORDS.test(cLower)) {
      return 'healthcare';
    }
  }

  // ---------------------------------------------------------------------------
  // 7. EDUCATION
  // ---------------------------------------------------------------------------
  const isEducationExcluded = RE_EDUCATION_NEGATIVE.test(cLower) || /\b(health|hospitals?)\b/.test(cLower);
  if (!isEducationExcluded) {
    if (RE_EDUCATION_SCHOOLS.test(cLower)) {
      return 'education';
    }
    if (RE_EDUCATION_WORDS.test(cLower)) {
      return 'education';
    }
  }

  return null;
}
