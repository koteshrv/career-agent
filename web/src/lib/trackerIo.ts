import type { ApplicationStatus, TrackedApplication } from '../types/tracker.ts';
import { STATUS_CONFIG } from '../types/tracker.ts';
import { parseReplies } from './replies.ts';
import { safeHttpUrl } from './utils.ts';

export type TrackerSource = 'careeragent' | 'teal' | 'huntr' | 'simplify' | 'generic';

export type TargetColumn =
  | 'company'
  | 'title'
  | 'status'
  | 'appliedDate'
  | 'url'
  | 'location'
  | 'salary'
  | 'notes';

export type ColumnMapping = Record<TargetColumn, string | null>;

export const TARGET_COLUMN_LABELS: Record<TargetColumn, { label: string; required: boolean }> = {
  company: { label: 'Company', required: true },
  title: { label: 'Job Title', required: true },
  status: { label: 'Stage / Status', required: false },
  appliedDate: { label: 'Applied Date', required: false },
  url: { label: 'Posting URL', required: false },
  location: { label: 'Location', required: false },
  salary: { label: 'Salary', required: false },
  notes: { label: 'Notes', required: false },
};

export const MAX_IMPORT_ROWS = 2000;
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const EXPORT_COLUMNS = [
  'Company',
  'Title',
  'Stage',
  'Applied Date',
  'URL',
  'Location',
  'Salary',
  'Notes',
  'Match Score',
  'Last Updated',
] as const;

// ---------------------------------------------------------------- CSV & Formula Sanitization

/**
 * Neutralises spreadsheet formula injection in a string cell.
 * If a cell starts with =, +, -, or @, prefix with a single quote.
 */
export function neutralizeFormula(value: string): string {
  if (!value) return value;
  // If already neutralized, do not double-quote
  if (value.startsWith("'") && /^[=+\-@]/.test(value.slice(1))) {
    return value;
  }
  if (/^[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Removes formula-neutralization prefix if present.
 */
export function unneutralizeFormula(value: string): string {
  if (value.startsWith("'") && /^[=+\-@]/.test(value.slice(1))) {
    return value.slice(1);
  }
  return value;
}

/**
 * Escapes a cell according to RFC 4180 and formula injection prevention.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'number' ? String(value) : neutralizeFormula(String(value));
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC 4180 compliant CSV string with a UTF-8 BOM prefix.
 */
export function applicationsToCsv(
  apps: TrackedApplication[],
  evaluations?: Record<string, { score: number }>
): string {
  const headerLine = EXPORT_COLUMNS.map(escapeCsvCell).join(',');
  const rowLines = apps.map((app) => {
    const stageLabel = STATUS_CONFIG[app.status]?.label ?? app.status;
    const matchScore =
      evaluations && app.id in evaluations
        ? Math.round(evaluations[app.id].score * 20)
        : '';
    const appliedDate = app.appliedDate ? app.appliedDate.slice(0, 10) : '';
    const updatedAt = app.updatedAt ? app.updatedAt.slice(0, 10) : '';

    return [
      escapeCsvCell(app.company),
      escapeCsvCell(app.title),
      escapeCsvCell(stageLabel),
      escapeCsvCell(appliedDate),
      escapeCsvCell(app.url),
      escapeCsvCell(app.location ?? ''),
      escapeCsvCell(app.salary ?? ''),
      escapeCsvCell(app.notes ?? ''),
      escapeCsvCell(matchScore),
      escapeCsvCell(updatedAt),
    ].join(',');
  });

  // UTF-8 BOM (\uFEFF) ensures Excel properly opens non-ASCII characters without mojibake
  return '\uFEFF' + [headerLine, ...rowLines].join('\r\n');
}

/**
 * Parses RFC 4180 CSV text into a 2D array of strings.
 * Handles quoted fields, embedded newlines, escaped quotes, and formula unneutralization.
 */
export function parseCsv(csvText: string): string[][] {
  let text = csvText;
  // Remove UTF-8 BOM if present
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let insideQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const char = text[i];

    if (insideQuotes) {
      if (char === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          // Escaped quote: ""
          currentCell += '"';
          i += 2;
          continue;
        } else {
          // End of quoted cell
          insideQuotes = false;
          i++;
          continue;
        }
      } else {
        currentCell += char;
        i++;
        continue;
      }
    } else {
      if (char === '"') {
        insideQuotes = true;
        i++;
        continue;
      } else if (char === ',') {
        currentRow.push(unneutralizeFormula(currentCell.trim()));
        currentCell = '';
        i++;
        continue;
      } else if (char === '\r') {
        if (i + 1 < len && text[i + 1] === '\n') {
          i++;
        }
        currentRow.push(unneutralizeFormula(currentCell.trim()));
        currentCell = '';
        if (currentRow.some((c) => c !== '')) {
          rows.push(currentRow);
        }
        currentRow = [];
        i++;
        continue;
      } else if (char === '\n') {
        currentRow.push(unneutralizeFormula(currentCell.trim()));
        currentCell = '';
        if (currentRow.some((c) => c !== '')) {
          rows.push(currentRow);
        }
        currentRow = [];
        i++;
        continue;
      } else {
        currentCell += char;
        i++;
        continue;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(unneutralizeFormula(currentCell.trim()));
    if (currentRow.some((c) => c !== '')) {
      rows.push(currentRow);
    }
  }

  return rows;
}

// ---------------------------------------------------------------- Source Detection

export function detectSource(headers: string[]): TrackerSource {
  const norm = headers.map((h) => h.toLowerCase().trim());
  const has = (keyword: string) => norm.some((h) => h.includes(keyword));
  const hasExact = (exact: string) => norm.includes(exact.toLowerCase());

  // CareerAgent export: has Match Score and Last Updated (or exactly our column headers)
  if (
    hasExact('match score') ||
    (hasExact('company') && hasExact('title') && hasExact('stage') && hasExact('last updated'))
  ) {
    return 'careeragent';
  }

  // Teal export: typically contains 'job post url', 'date saved', or 'teal'
  if (
    has('job post url') ||
    (has('date saved') && has('stage')) ||
    has('teal') ||
    (has('company') && has('job title') && has('compensation') && has('stage'))
  ) {
    return 'teal';
  }

  // Huntr export: uses 'List' for stage/board column, plus 'Date Added' or 'Application Date'
  if (
    hasExact('list') ||
    (has('date added') && (has('company') || has('title'))) ||
    (has('application date') && has('list'))
  ) {
    return 'huntr';
  }

  // Simplify export: Company, Position, Status/Date Applied, Link
  if (
    hasExact('position') &&
    (hasExact('link') || hasExact('job link')) &&
    (hasExact('status') || hasExact('date applied'))
  ) {
    return 'simplify';
  }

  return 'generic';
}

// ---------------------------------------------------------------- Column Mapping

export function guessColumnMapping(
  headers: string[],
  source: TrackerSource = 'generic'
): ColumnMapping {
  const mapping: ColumnMapping = {
    company: null,
    title: null,
    status: null,
    appliedDate: null,
    url: null,
    location: null,
    salary: null,
    notes: null,
  };

  const findHeader = (patterns: RegExp[]): string | null => {
    for (const pat of patterns) {
      for (const h of headers) {
        if (pat.test(h.trim())) return h;
      }
    }
    return null;
  };

  // Specific overrides per known source
  if (source === 'careeragent') {
    mapping.company = findHeader([/^company$/i]);
    mapping.title = findHeader([/^title$/i]);
    mapping.status = findHeader([/^stage$/i, /^status$/i]);
    mapping.appliedDate = findHeader([/^applied\s*date$/i]);
    mapping.url = findHeader([/^url$/i]);
    mapping.location = findHeader([/^location$/i]);
    mapping.salary = findHeader([/^salary$/i]);
    mapping.notes = findHeader([/^notes$/i]);
    return mapping;
  }

  if (source === 'teal') {
    mapping.company = findHeader([/^company(\s*name)?$/i, /company/i]);
    mapping.title = findHeader([/^job\s*title$/i, /^position$/i, /title/i]);
    mapping.status = findHeader([/^stage$/i, /^status$/i]);
    mapping.appliedDate = findHeader([/^date\s*applied$/i, /^date\s*saved$/i, /date/i]);
    mapping.url = findHeader([/^job\s*post\s*url$/i, /^job\s*url$/i, /^url$/i, /link/i]);
    mapping.location = findHeader([/^location$/i, /location/i]);
    mapping.salary = findHeader([/^compensation$/i, /^salary$/i]);
    mapping.notes = findHeader([/^notes?$/i]);
    return mapping;
  }

  if (source === 'huntr') {
    mapping.company = findHeader([/^company$/i, /company/i]);
    mapping.title = findHeader([/^title$/i, /^job\s*title$/i, /title/i]);
    mapping.status = findHeader([/^list$/i, /^stage$/i, /^status$/i]);
    mapping.appliedDate = findHeader([/^application\s*date$/i, /^date\s*added$/i, /date/i]);
    mapping.url = findHeader([/^url$/i, /url/i, /link/i]);
    mapping.location = findHeader([/^location$/i]);
    mapping.salary = findHeader([/^salary$/i, /salary/i]);
    mapping.notes = findHeader([/^notes?$/i]);
    return mapping;
  }

  if (source === 'simplify') {
    mapping.company = findHeader([/^company$/i, /company/i]);
    mapping.title = findHeader([/^position$/i, /^job\s*title$/i, /title/i]);
    mapping.status = findHeader([/^status$/i, /^stage$/i]);
    mapping.appliedDate = findHeader([/^date\s*applied$/i, /^applied\s*date$/i, /date/i]);
    mapping.url = findHeader([/^link$/i, /^job\s*link$/i, /^url$/i]);
    mapping.location = findHeader([/^location$/i]);
    mapping.salary = findHeader([/^salary$/i, /salary/i, /compensation/i]);
    mapping.notes = findHeader([/^notes?$/i]);
    return mapping;
  }

  mapping.company = findHeader([
    /^company(\s*name)?$/i,
    /^employer(\s*name)?$/i,
    /^organization$/i,
    /company/i,
    /employer/i,
    /organization/i,
  ]);
  mapping.title = findHeader([
    /^job\s*title$/i,
    /^title$/i,
    /^position$/i,
    /^role$/i,
    /title/i,
    /position/i,
  ]);
  mapping.status = findHeader([
    /^stage$/i,
    /^status$/i,
    /^list$/i,
    /^state$/i,
    /^step$/i,
    /stage/i,
    /status/i,
  ]);
  mapping.appliedDate = findHeader([
    /^applied\s*date$/i,
    /^date\s*applied$/i,
    /^date\s*added$/i,
    /^date\s*saved$/i,
    /^applied$/i,
    /^date$/i,
    /applied/i,
    /date/i,
  ]);
  mapping.url = findHeader([
    /^posting\s*url$/i,
    /^job\s*url$/i,
    /^url$/i,
    /^job\s*link$/i,
    /^link$/i,
    /url/i,
    /link/i,
  ]);
  mapping.location = findHeader([
    /^location$/i,
    /^job\s*location$/i,
    /^city$/i,
    /location/i,
  ]);
  mapping.salary = findHeader([
    /^salary$/i,
    /^compensation$/i,
    /^pay$/i,
    /^ctc$/i,
    /salary/i,
    /compensation/i,
  ]);
  mapping.notes = findHeader([
    /^notes?$/i,
    /^comments?$/i,
    /^description$/i,
    /notes?/i,
  ]);

  return mapping;
}

// ---------------------------------------------------------------- Stage Mapping

/**
 * Maps raw stage names from other tools and spreadsheets to CareerAgent's ApplicationStatus.
 * Default is SAVED if unrecognized.
 */
export function mapStage(rawStage?: string | null): ApplicationStatus {
  if (!rawStage) return 'SAVED';
  const s = rawStage.trim().toLowerCase().replace(/[-_]/g, ' ');

  // Saved / Wishlist stages
  if (
    /^(saved|wishlist|wish\s*list|bookmarked|bookmark|interested|prospect|queue|to\s*apply|backlog|draft|considering|favorite)$/.test(
      s
    )
  ) {
    return 'SAVED';
  }

  // Applied stages
  if (
    /^(applied|application\s*submitted|submitted|in\s*review|under\s*review|reviewing|active|sent|pending)$/.test(
      s
    )
  ) {
    return 'APPLIED';
  }

  // Interviewing stages
  if (
    /^(interview|interviewing|phone\s*screen|screen|recruiter\s*screen|technical(\s*screen)?|tech\s*screen|onsite|first\s*round|second\s*round|final\s*round|hiring\s*manager|assessment|take\s*home|coding\s*test)$/.test(
      s
    )
  ) {
    return 'INTERVIEWING';
  }

  // Offer stages
  if (
    /^(offer|offered|offer\s*received|offer\s*accepted|accepted|negotiating|negotiation)$/.test(
      s
    )
  ) {
    return 'OFFER';
  }

  // Archived / Rejected stages
  if (
    /^(rejected|reject|declined|not\s*selected|passed|ghosted|closed|archived|withdrawn|unsuccessful|denied)$/.test(
      s
    )
  ) {
    return 'ARCHIVED';
  }

  // Substring checks for compound names (e.g. "Round 1 Interview", "Offer - In Negotiation", "Onsite Round")
  if (
    s.includes('interview') ||
    s.includes('screen') ||
    s.includes('assessment') ||
    s.includes('onsite') ||
    s.includes('round')
  ) {
    return 'INTERVIEWING';
  }
  if (s.includes('offer')) {
    return 'OFFER';
  }
  if (s.includes('reject') || s.includes('declined') || s.includes('archive')) {
    return 'ARCHIVED';
  }
  if (s.includes('appl') || s.includes('submit')) {
    return 'APPLIED';
  }

  return 'SAVED';
}

// ---------------------------------------------------------------- Deduplication

export function normalizeCompany(company: string): string {
  return company.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeUrl(url?: string | null): string {
  if (!url) return '';
  let u = url.trim().toLowerCase();
  u = u.replace(/^https?:\/\//, '');
  u = u.replace(/^www\./, '');
  u = u.replace(/\/+$/, '');
  return u;
}

export function makeDedupeKey(company: string, title: string, url?: string | null): string {
  return `${normalizeCompany(company)}:::${normalizeTitle(title)}:::${normalizeUrl(url)}`;
}

// ---------------------------------------------------------------- Date Parsing

/**
 * Checks whether the environment's locale formats days before months (DD/MM).
 * In ambiguous cases (05/06/2026), UK/EU/IN formats 5 June, while US formats May 6.
 */
export function isDayFirstLocale(locale?: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(locale || undefined).formatToParts(new Date(2026, 0, 20));
    const dayIdx = parts.findIndex((p) => p.type === 'day');
    const monthIdx = parts.findIndex((p) => p.type === 'month');
    return dayIdx !== -1 && monthIdx !== -1 ? dayIdx < monthIdx : true;
  } catch {
    return true; // default DD/MM (most locales)
  }
}

/**
 * Parses dates leniently.
 * Prioritizes ISO (YYYY-MM-DD). If ambiguous (dd/mm/yyyy vs mm/dd/yyyy), uses browser locale.
 * Also parses Excel serial date numbers and common natural date formats.
 * Returns ISO date format YYYY-MM-DD or null.
 */
export function parseDateLeniently(input: unknown, locale?: string): string | null {
  if (input === null || input === undefined) return null;

  // Handle number (e.g. Excel serial date)
  if (typeof input === 'number' || (typeof input === 'string' && /^\d{5}$/.test(input.trim()))) {
    const num = Number(input);
    if (num >= 20000 && num <= 65000) {
      // Excel epoch begins Dec 30 1899 (accounting for 1900 leap year bug)
      const date = new Date(Math.round((num - 25569) * 86400 * 1000));
      if (!isNaN(date.getTime())) {
        return date.toISOString().slice(0, 10);
      }
    }
  }

  const str = String(input).trim();
  if (!str) return null;

  // 1. ISO date: YYYY-MM-DD or YYYY/MM/DD or full ISO timestamp
  const isoMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // 2. Ambiguous slash or dot or hyphen: A/B/YYYY or A-B-YYYY
  const slashMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (slashMatch) {
    const part1 = parseInt(slashMatch[1], 10);
    const part2 = parseInt(slashMatch[2], 10);
    const y = parseInt(slashMatch[3], 10);

    let day = part1;
    let month = part2;

    if (part1 > 12) {
      // Must be DD/MM/YYYY
      day = part1;
      month = part2;
    } else if (part2 > 12) {
      // Must be MM/DD/YYYY
      month = part1;
      day = part2;
    } else {
      // Ambiguous: check locale
      if (isDayFirstLocale(locale)) {
        day = part1;
        month = part2;
      } else {
        month = part1;
        day = part2;
      }
    }

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 3. Fallback to standard Date.parse
  const parsed = Date.parse(str);
  if (!isNaN(parsed)) {
    const d = new Date(parsed);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    if (y >= 1990 && y <= 2100) {
      return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return null;
}

// ---------------------------------------------------------------- Limits & Validation

export function validateImportLimits(input: {
  fileSize?: number;
  rowCount?: number;
}): { valid: boolean; error?: string } {
  if (input.fileSize !== undefined && input.fileSize > MAX_FILE_BYTES) {
    return {
      valid: false,
      error: 'File exceeds the 5 MB limit.',
    };
  }
  if (input.rowCount !== undefined && input.rowCount > MAX_IMPORT_ROWS) {
    return {
      valid: false,
      error: 'Imports are limited to 2,000 rows at a time.',
    };
  }
  return { valid: true };
}

// ---------------------------------------------------------------- Analysis & Preparation

export interface ParsedImportRow {
  rowIndex: number;
  company: string;
  title: string;
  status: ApplicationStatus;
  appliedDate?: string;
  url?: string;
  location?: string;
  salary?: string;
  notes?: string;
  isValid: boolean;
  error?: string;
  isDuplicate: boolean;
  dedupeKey: string;
}

export interface TrackerImportAnalysis {
  source: TrackerSource;
  headers: string[];
  mapping: ColumnMapping;
  rows: ParsedImportRow[];
  toAddCount: number;
  duplicateCount: number;
  errorCount: number;
  limitError?: string;
}

/**
 * Analyzes tabular data (headers + rows), evaluates mappings, detects source,
 * validates mandatory fields, parses dates, and identifies duplicates against existing pipeline items.
 */
export function analyzeImportData(
  tableRows: string[][],
  existingApps: TrackedApplication[],
  customMapping?: Partial<ColumnMapping>,
  locale?: string
): TrackerImportAnalysis {
  if (tableRows.length === 0) {
    return {
      source: 'generic',
      headers: [],
      mapping: guessColumnMapping([]),
      rows: [],
      toAddCount: 0,
      duplicateCount: 0,
      errorCount: 0,
    };
  }

  const headers = tableRows[0].map((h) => h.trim());
  const dataRows = tableRows.slice(1);

  const rowCapCheck = validateImportLimits({ rowCount: dataRows.length });
  const limitError = rowCapCheck.valid ? undefined : rowCapCheck.error;

  const source = detectSource(headers);
  const autoMapping = guessColumnMapping(headers, source);
  const mapping: ColumnMapping = {
    ...autoMapping,
    ...(customMapping ?? {}),
  };

  const headerIndices: Record<TargetColumn, number> = {
    company: headers.indexOf(mapping.company ?? ''),
    title: headers.indexOf(mapping.title ?? ''),
    status: headers.indexOf(mapping.status ?? ''),
    appliedDate: headers.indexOf(mapping.appliedDate ?? ''),
    url: headers.indexOf(mapping.url ?? ''),
    location: headers.indexOf(mapping.location ?? ''),
    salary: headers.indexOf(mapping.salary ?? ''),
    notes: headers.indexOf(mapping.notes ?? ''),
  };

  // Populate seenKeys with existing pipeline items
  const seenKeys = new Set<string>();
  for (const app of existingApps) {
    seenKeys.add(makeDedupeKey(app.company, app.title, app.url));
  }

  const parsedRows: ParsedImportRow[] = [];
  let toAddCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  for (let idx = 0; idx < dataRows.length; idx++) {
    const r = dataRows[idx];
    const getVal = (col: TargetColumn): string => {
      const colIdx = headerIndices[col];
      return colIdx >= 0 && colIdx < r.length ? r[colIdx]?.trim() ?? '' : '';
    };

    const company = getVal('company');
    const title = getVal('title');
    const rawStatus = getVal('status');
    const rawAppliedDate = getVal('appliedDate');
    const url = safeHttpUrl(getVal('url')) ?? '';
    const location = getVal('location') || undefined;
    const salary = getVal('salary') || undefined;
    const notes = getVal('notes') || undefined;

    let isValid = true;
    let error: string | undefined;

    if (!company) {
      isValid = false;
      error = 'Missing company name';
    } else if (!title) {
      isValid = false;
      error = 'Missing job title';
    }

    const status = mapStage(rawStatus);
    const parsedDate = parseDateLeniently(rawAppliedDate, locale);
    const appliedDate = parsedDate
      ? `${parsedDate}T00:00:00.000Z`
      : undefined;

    const dedupeKey = makeDedupeKey(company, title, url);
    let isDuplicate = false;

    if (isValid) {
      if (seenKeys.has(dedupeKey)) {
        isDuplicate = true;
        duplicateCount++;
      } else {
        seenKeys.add(dedupeKey);
        toAddCount++;
      }
    } else {
      errorCount++;
    }

    parsedRows.push({
      rowIndex: idx + 1,
      company,
      title,
      status,
      appliedDate,
      url: url || undefined,
      location,
      salary,
      notes,
      isValid,
      error,
      isDuplicate,
      dedupeKey,
    });
  }

  return {
    source,
    headers,
    mapping,
    rows: parsedRows,
    toAddCount,
    duplicateCount,
    errorCount,
    limitError,
  };
}

// ---------------------------------------------------------------- JSON Parser

/**
 * Parses JSON import (either array of TrackedApplication or container with pipeline/applications/items array).
 */
export function parseJsonImport(jsonText: string): TrackedApplication[] | null {
  try {
    const data = JSON.parse(jsonText);
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.applications)
      ? data.applications
      : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.pipeline)
      ? data.pipeline
      : null;

    if (!rawList) return null;

    return (rawList as unknown[])
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).company && (item as Record<string, unknown>).title))
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : '',
        company: String(item.company),
        title: String(item.title),
        url: safeHttpUrl(item.url) ?? '',
        location: typeof item.location === 'string' ? item.location : undefined,
        salary: typeof item.salary === 'string' ? item.salary : undefined,
        status: mapStage(typeof item.status === 'string' ? item.status : undefined),
        appliedDate:
          typeof item.appliedDate === 'string' && item.appliedDate
            ? item.appliedDate
            : new Date().toISOString(),
        followUpDate: typeof item.followUpDate === 'string' ? item.followUpDate : undefined,
        followedUp: Boolean(item.followedUp),
        notes: typeof item.notes === 'string' ? item.notes : undefined,
        contactName: typeof item.contactName === 'string' ? item.contactName : undefined,
        contactEmail: typeof item.contactEmail === 'string' ? item.contactEmail : undefined,
        atsProvider: typeof item.atsProvider === 'string' ? item.atsProvider : undefined,
        replies: parseReplies(item.replies),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
      }));
  } catch {
    return null;
  }
}
