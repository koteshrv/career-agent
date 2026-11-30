import type { TrackedApplication } from '../types/tracker';
import { followUpTarget } from './followups.ts';

/** RFC 5545 TEXT escaping: backslash first, then ; , and newlines. */
export const icsEscape = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');

/** Folds a content line at 75 octets (never inside a UTF-8 character): CRLF + one space per continuation. */
export function icsFold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  const enc = new TextEncoder();
  for (const ch of line) {
    const n = enc.encode(ch).length;
    // Continuation lines start with a space that counts toward the 75.
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const stamp = (d: Date) => `${day(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;

/** An all-day calendar event on the application's follow-up day. Lines end in CRLF. */
export function followUpIcs(app: TrackedApplication, now = new Date()): string {
  const start = new Date(followUpTarget(app));
  const next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CareerAgent//Pipeline//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:followup-${icsEscape(app.id)}@careeragent.fyi`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART;VALUE=DATE:${day(start)}`,
    `DTEND;VALUE=DATE:${day(next)}`,
    `SUMMARY:${icsEscape(`Follow up: ${app.title} at ${app.company}`)}`,
    `DESCRIPTION:${icsEscape(`Follow up on your ${app.title} application at ${app.company}.${app.url ? `\n${app.url}` : ''}`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/** Saves the .ics through a temporary link; client side only. */
export function downloadFollowUpIcs(app: TrackedApplication) {
  const url = URL.createObjectURL(new Blob([followUpIcs(app)], { type: 'text/calendar;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `followup-${app.company.replace(/[^\w-]+/g, '-').slice(0, 40) || 'job'}.ics` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
