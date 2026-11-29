/** Countries and cities, just enough to tell which country a job or a question is about. */

export const COUNTRY_NAMES: Record<string, string[]> = {
  IN: ['India'],
  US: ['United States', 'United States of America', 'USA', 'US'],
  GB: ['United Kingdom', 'UK', 'Great Britain'],
  CA: ['Canada'],
  DE: ['Germany'],
  SG: ['Singapore'],
  AU: ['Australia'],
  NL: ['Netherlands'],
  IE: ['Ireland'],
  FR: ['France'],
  AE: ['United Arab Emirates', 'UAE'],
  JP: ['Japan'],
  MY: ['Malaysia'],
  ID: ['Indonesia'],
  PH: ['Philippines'],
  ES: ['Spain'],
  PL: ['Poland'],
  IL: ['Israel'],
  BR: ['Brazil'],
  MX: ['Mexico'],
};

const NAME_RE: Array<[RegExp, string]> = [
  [/\bindia\b|\bbharat\b/i, 'IN'],
  [/\bunited states\b|\bu\.s\.a?\.?(?=\s|,|$)|\bamerica\b/i, 'US'],
  [/\bunited kingdom\b|\bengland\b|\bscotland\b|\bgreat britain\b|\blondon\b|\bmanchester\b/i, 'GB'],
  [/\bcanada\b|\btoronto\b|\bvancouver\b|\bmontreal\b/i, 'CA'],
  [/\bgermany\b|\bberlin\b|\bmunich\b|\bmünchen\b|\bhamburg\b/i, 'DE'],
  [/\bsingapore\b/i, 'SG'],
  [/\baustralia\b|\bsydney\b|\bmelbourne\b/i, 'AU'],
  [/\bnetherlands\b|\bamsterdam\b/i, 'NL'],
  [/\bireland\b|\bdublin\b/i, 'IE'],
  [/\bfrance\b|\bparis\b/i, 'FR'],
  [/\bunited arab emirates\b|\bdubai\b|\babu dhabi\b/i, 'AE'],
  [/\bjapan\b|\btokyo\b/i, 'JP'],
  [/\bmalaysia\b|\bkuala lumpur\b/i, 'MY'],
  [/\bindonesia\b|\bjakarta\b/i, 'ID'],
  [/\bphilippines\b|\bmanila\b/i, 'PH'],
  [/\bspain\b|\bmadrid\b|\bbarcelona\b/i, 'ES'],
  [/\bpoland\b|\bwarsaw\b/i, 'PL'],
  [/\bisrael\b|\btel aviv\b/i, 'IL'],
  [/\bbrazil\b|\bsão paulo\b|\bsao paulo\b/i, 'BR'],
  [/\bmexico\b/i, 'MX'],
  // Indian cities: most postings name only the city.
  [/\b(bengaluru|bangalore|mumbai|bombay|pune|hyderabad|chennai|madras|delhi|new delhi|ncr|gurgaon|gurugram|noida|kolkata|ahmedabad|jaipur|kochi|cochin|chandigarh|mohali|indore|coimbatore|trivandrum|thiruvananthapuram|mysore|mysuru|nagpur|bhubaneswar|vadodara|lucknow|visakhapatnam|surat|karnataka|maharashtra|telangana|tamil nadu|haryana|kerala)\b/i, 'IN'],
  [/\b(san francisco|new york|nyc|seattle|austin|boston|chicago|los angeles|denver|atlanta|san jose|palo alto|mountain view|sunnyvale|menlo park|miami|washington,? d\.?c)\b/i, 'US'],
];
// Upper-case tokens only ("Tell us" is not the US).
const CODE_RE: Array<[RegExp, string]> = [
  [/\b(US|USA)\b/, 'US'],
  [/\bUK\b/, 'GB'],
  [/\bIND\b/, 'IN'],
  [/\bUAE\b/, 'AE'],
  [/,\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/, 'US'],
];

/** The single country a text names (ISO code), or null when it names none or several. */
export function countryOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const found = new Set<string>();
  for (const [re, c] of NAME_RE) if (re.test(text)) found.add(c);
  for (const [re, c] of CODE_RE) if (re.test(text)) found.add(c);
  return found.size === 1 ? [...found][0] : null;
}

const CITY_ALIASES: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', gurgaon: 'gurugram', calcutta: 'kolkata', 'new delhi': 'delhi', cochin: 'kochi', mysore: 'mysuru' };
/** One spelling per city, so "Bangalore" and "Bengaluru" are the same answer key. */
export const canonicalCity = (c: string) => {
  const k = c.toLowerCase().trim();
  return CITY_ALIASES[k] ?? k;
};
/** Other spellings of a city, for matching option lists. */
export const cityAliases = (c: string) => {
  const k = canonicalCity(c);
  return [k, ...Object.entries(CITY_ALIASES).filter(([, v]) => v === k).map(([a]) => a)];
};
const CITY_IN_TEXT = /\b(bengaluru|bangalore|mumbai|bombay|pune|hyderabad|chennai|madras|new delhi|delhi|gurgaon|gurugram|noida|kolkata|ahmedabad|jaipur|kochi|chandigarh|mohali|indore|coimbatore|trivandrum|mysore|mysuru|san francisco|new york|seattle|austin|london|singapore|dubai|toronto|berlin|amsterdam)\b/i;
/** The city a question names ("work from office in Chennai?"), canonical, or null. */
export function cityIn(text: string): string | null {
  const m = text.match(CITY_IN_TEXT);
  return m ? canonicalCity(m[1]) : null;
}

/** "Bengaluru, Karnataka, India" → its parts; the country from the last part (or a US state code). */
export function parseLocation(location: string): { city: string; state: string; country: string; code: string | null } {
  const parts = location.split(',').map((s) => s.trim()).filter(Boolean);
  const code = countryOf(location);
  const lastIsCountry = parts.length > 1 && !!countryOf(parts[parts.length - 1]) && !/^[A-Z]{2}$/.test(parts[parts.length - 1]);
  const country = code ? COUNTRY_NAMES[code]?.[0] ?? '' : '';
  const rest = lastIsCountry ? parts.slice(0, -1) : parts;
  return { city: rest[0] ?? '', state: rest.length > 1 ? rest[1] : '', country, code };
}
