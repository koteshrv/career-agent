// Shared HTML -> text for detail fetchers. Unlike providers/_html-to-text.mjs
// it has no 4,000-char cap and keeps paragraph/list structure as newlines.
import { decodeEntities } from '../providers/_html-entities.mjs';

// A quoted attribute value never spans a tag boundary; a stray quote (TCS: <p normal"="">) is plain text,
// otherwise it swallows everything up to the next quote in the document.
// The stray-quote alternatives apply only when no closing quote follows, so a quote has one reading (no exponential backtracking).
const TAG_RE = /<(?:[^>"']|"[^"<]*"|'[^'<]*'|"(?![^"<]*")|'(?![^'<]*'))+>/g;
const MEDIA_RE = /<(script|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>/gi;

function strip(s) {
  return s
    .replace(MEDIA_RE, ' ')
    .replace(/<\s*br\s*\/?>|<\/\s*(p|div|h[1-6]|ul|ol|tr|table|section)\s*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '\n- ')
    .replace(/<\s*h[1-6]\b[^>]*>/gi, '\n### ')
    .replace(TAG_RE, ' ');
}

/** @param {unknown} html @returns {string} */
export function htmlToTextFull(html) {
  if (typeof html !== 'string' || !html) return '';
  // Escaped payloads (&lt;p&gt;) need a second decode+strip pass, as in providers/_html-to-text.mjs.
  // source newlines are not layout; only block tags add real ones
  const once = decodeEntities(strip(html.replace(/\s+/g, ' ')));
  const twice = decodeEntities(strip(once));
  return strip(twice)
    .replace(/<(?=\/?[a-z!?])/gi, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/^- *\n/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Join non-empty text parts as paragraphs. */
export const joinParts = parts => parts.map(p => (p || '').trim()).filter(Boolean).join('\n\n');
