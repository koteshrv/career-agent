// @ts-check
// Shared bits for the Indian government / PSU recruitment-notice providers
// (isro, sbi, hal, cdac): the tech-post classifier, Indian date
// formats, the "still open" rule and a city lookup. Starts with `_`, so
// _registry.mjs does not load it as a provider.

// Post names that are tech-relevant: Scientist/Engineer, IT/systems officers,
// software, electronics, CS, data. Deliberately loose — a government advert
// title is short and a false negative is a lost posting. Entries opt out of
// the filter with `all_posts: true`.
const TECH_RE = new RegExp([
  String.raw`scientist`, String.raw`engineer`, String.raw`engineering`, String.raw`software`,
  String.raw`develop(?:er|ment engineer)`, String.raw`programm(?:er|ing)`, String.raw`\bit\b`,
  String.raw`information technology`, String.raw`information security`, String.raw`computer`,
  String.raw`comput(?:ing|ational)`, String.raw`cyber`, String.raw`\bdata\b`, String.raw`database`,
  String.raw`\bdba\b`, String.raw`analytics`, String.raw`\bai\b`, String.raw`artificial intelligence`,
  String.raw`machine learning`, String.raw`\bml\b`, String.raw`electronic`, String.raw`electrical`,
  String.raw`telecom`, String.raw`network`, String.raw`\bsystems?\b`, String.raw`architect`,
  String.raw`devops`, String.raw`cloud`, String.raw`\btechnical\b`, String.raw`scientific assistant`,
  String.raw`research (?:fellow|associate|scientist)`, String.raw`\bjrf\b`, String.raw`\bhpc\b`,
  String.raw`quantum`, String.raw`\bciso\b`, String.raw`security engineer`,
  String.raw`project (?:engineer|associate|manager|staff)`, String.raw`\bcse\b`, String.raw`\bece\b`,
].join('|'), 'i');

/** @param {string} text */
export const isTechPost = (text) => TECH_RE.test(String(text ?? ''));

// Notices that are not openings: results, shortlists, admit cards, joining
// instructions. Boards that mix them into the openings list (hal, cdac) drop
// them even with `all_posts: true`.
const NOT_AN_OPENING_RE = /\b(?:results?|short-?listed|select(?:ed)? list|selected candidates|list of (?:provisionally )?(?:qualified|selected|shortlisted)? ?candidates|joining instructions?|answer keys?|admit cards?|hall tickets?|call letters?|interview schedule|cancell?ation|corrigendum|provisional offer|notice regarding)\b/i;

/** @param {string} text */
export const isNotAnOpening = (text) => NOT_AN_OPENING_RE.test(String(text ?? ''));

/** `all_posts: true` on the entry turns the tech filter off. */
export const wantsAllPosts = (entry) => entry?.all_posts === true;

const DAY_MS = 86_400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * An Indian-format date → epoch ms (UTC midnight), or undefined.
 * Handles `09-11-2026` / `09.11.2026` / `9/11/2026` (day first),
 * `07-Oct-2026`, `July 27, 2026`, `August 24,2026`, `Jan 23,2026`.
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function parseIndianDate(value) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  let d, m, y;
  let hit = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/);
  if (hit) [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = s.match(/^(\d{1,2})[- ]([A-Za-z]{3,9})[- ,]+(\d{4})$/))) [d, m, y] = [Number(hit[1]), MONTHS.indexOf(hit[2].slice(0, 3).toLowerCase()) + 1, Number(hit[3])];
  else if ((hit = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? ?(\d{4})$/))) [d, m, y] = [Number(hit[2]), MONTHS.indexOf(hit[1].slice(0, 3).toLowerCase()) + 1, Number(hit[3])];
  else return undefined;
  if (m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const ms = Date.UTC(y, m - 1, d);
  // Date.UTC rolls 31-02 over into March; reject instead of inventing a date.
  return new Date(ms).getUTCDate() === d ? ms : undefined;
}

// An advert with no closing date counts as open for this long after it opened.
export const NO_DEADLINE_WINDOW_MS = 60 * DAY_MS;

/**
 * Still accepting applications? The closing day itself counts (IST is ahead
 * of UTC, so a whole extra day is the safe side).
 * @param {{ postedAt?: number, closingAt?: number }} job
 * @param {number} now
 */
export function isOpen(job, now) {
  if (job.closingAt !== undefined) return job.closingAt + DAY_MS > now;
  if (job.postedAt !== undefined) return now - job.postedAt < NO_DEADLINE_WINDOW_MS;
  return false;
}

// Cities that host the centres / divisions these boards advertise for.
// Longest names first so "Navi Mumbai" wins over "Mumbai".
const CITIES = [
  ['thiruvananthapuram', 'Thiruvananthapuram'], ['trivandrum', 'Thiruvananthapuram'],
  ['bengaluru', 'Bengaluru'], ['bangalore', 'Bengaluru'], ['hyderabad', 'Hyderabad'],
  ['ahmedabad', 'Ahmedabad'], ['sriharikota', 'Sriharikota'], ['mahendragiri', 'Mahendragiri'],
  ['navi mumbai', 'Navi Mumbai'], ['mumbai', 'Mumbai'], ['new delhi', 'New Delhi'], ['delhi', 'Delhi'],
  ['chennai', 'Chennai'], ['kolkata', 'Kolkata'], ['pune', 'Pune'], ['noida', 'Noida'],
  ['mohali', 'Mohali'], ['patna', 'Patna'], ['guwahati', 'Guwahati'], ['imphal', 'Imphal'],
  ['silchar', 'Silchar'], ['shillong', 'Shillong'], ['lucknow', 'Lucknow'], ['kanpur', 'Kanpur'],
  ['korwa', 'Korwa'], ['nasik', 'Nashik'], ['nashik', 'Nashik'], ['koraput', 'Koraput'],
  ['barrackpore', 'Barrackpore'], ['hassan', 'Hassan'], ['gadanki', 'Gadanki'], ['dehradun', 'Dehradun'],
  ['valiamala', 'Thiruvananthapuram'], ['jodhpur', 'Jodhpur'], ['bhopal', 'Bhopal'], ['gandhinagar', 'Gandhinagar'],
];

/**
 * First known city named in the text, else "India".
 * @param {string} text
 */
export function findCity(text) {
  const low = String(text ?? '').toLowerCase();
  let best = null;
  for (const [needle, city] of CITIES) {
    const i = low.search(new RegExp(String.raw`\b${needle}\b`));
    if (i >= 0 && (best === null || i < best.i)) best = { i, city };
  }
  return best ? best.city : 'India';
}

/** Readable `d Mon yyyy` for a UTC-midnight epoch, for description text. */
export const formatDate = (ms) => new Date(ms).toUTCString().slice(5, 16);

/**
 * Log the tech/total split (stderr via bridge) and apply the filter.
 * @template {{ title: string, description?: string }} J
 * @param {string} id
 * @param {any} entry
 * @param {J[]} jobs
 * @param {(job: J) => string} [textOf]
 * @returns {J[]}
 */
export function filterTech(id, entry, jobs, textOf = (j) => j.title) {
  const tech = jobs.filter((j) => isTechPost(textOf(j)));
  console.warn(`${id}: ${tech.length} tech-relevant of ${jobs.length} open posts${wantsAllPosts(entry) ? ' (all_posts: returning all)' : ''}`);
  return wantsAllPosts(entry) ? jobs : tech;
}
