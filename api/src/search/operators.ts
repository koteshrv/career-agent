/**
 * Query operators in free-text `q`, parsed before the word/synonym layer (rank.ts, nlquery.ts): a leading `title:` restricts the
 * words to the title; an uppercase `OR` outside double quotes separates alternatives (at most MAX_ALTERNATIVES). Alternatives become
 * comma parts, which the route already scores together. Quoted phrases and a leading minus are left untouched. Any doubt (unbalanced
 * quote, an empty side of OR, too many alternatives, nothing after `title:`) returns the query unchanged. Pure.
 */
export const MAX_ALTERNATIVES = 5;

export interface ParsedOperators { q: string; titleOnly: boolean; alternatives: number }

export function parseOperators(raw: string): ParsedOperators {
  const same: ParsedOperators = { q: raw, titleOnly: false, alternatives: 1 };
  let text = raw.trim();
  if (!text || (text.match(/"/g)?.length ?? 0) % 2 === 1) return same;
  let titleOnly = false;
  const t = /^title:\s*(\S.*)$/is.exec(text);
  if (t) { titleOnly = true; text = t[1]; }
  // Hide quoted spans so an OR inside a phrase is not an operator.
  const quoted: string[] = [];
  const masked = text.replace(/"[^"]*"/g, (m) => `\u0000${quoted.push(m) - 1}\u0000`);
  const parts = masked.split(/\s+OR\s+/);
  const unmask = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => quoted[Number(i)]);
  if (parts.length > 1) {
    const alts = parts.map((p) => unmask(p).trim());
    if (alts.some((a) => !a || /(^|\s)OR(\s|$)/.test(a)) || alts.length > MAX_ALTERNATIVES || /^OR\b|\bOR$/.test(masked.trim())) return same;
    return { q: alts.join(', '), titleOnly, alternatives: alts.length };
  }
  if (/^OR\s|\sOR$/.test(masked.trim())) return same; // a dangling OR: leave it as the word it may be
  return titleOnly ? { q: text, titleOnly, alternatives: 1 } : same;
}
