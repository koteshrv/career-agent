/** A posting title as people write it: ATS underscores as spaces ("IN_Senior Associate_Data Engineer" -> "IN Senior Associate Data Engineer"). */
export const prettyTitle = (t: string) => t.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
/** A company without a trailing ATS tag: "Pwc (Nonpublic Postings)", "Cisco (cisco)", "TJX (jobs.tjx.com)". A real bracket ("Acme (India)") stays. */
export const prettyCompany = (c: string) => c.replace(/\s*\((?:[^)]*[Pp]ostings|[^)A-Z]*\.[a-z]{2,}|[a-z0-9 _-]+)\)\s*$/, '').trim() || c;
