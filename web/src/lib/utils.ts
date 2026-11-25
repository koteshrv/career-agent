import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** The one number format for counts everywhere (Indian grouping: 11,84,591). */
export const fmtNum = (n: number): string => n.toLocaleString('en-IN');

/** "1.18M+" / "178k+" / "950": a large total for a headline, rounded down. */
export const fmtBig = (n: number): string =>
  n >= 1_000_000 ? `${(Math.floor(n / 10_000) / 100).toFixed(2)}M+` : n >= 1000 ? `${Math.floor(n / 1000)}k+` : fmtNum(n);

/** "22 Nov, 10:59 pm" in the viewer's time zone; the year only when it is not this one. The one date-and-time format for lists and stamps. */
export function formatListDate(iso?: string | null, now = Date.now()): string {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return '';
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', hour12: true });
}

export function formatRelativeTime(dateString?: string | null): string {
  if (!dateString) return 'Recently';
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  
  if (isNaN(diffMs)) return 'Recently';
  if (diffMs < 0) return 'Just now';

  const diffMins = Math.floor(diffMs / (1000 * 60));
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return '1d ago';
  if (diffDays < 30) return `${diffDays}d ago`;

  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;

  const diffYears = Math.floor(diffMonths / 12);
  return `${diffYears}y ago`;
}

export function formatShortDate(dateString?: string | null): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function formatExactDate(dateString?: string | null): string {
  if (!dateString) return 'Recently';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return 'Recently';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatFullDate(dateString?: string | null): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}


const CURRENCY_SYMBOL_CODE: Record<string, string> = { $: 'USD', '₹': 'INR', Rs: 'INR', 'Rs.': 'INR', '€': 'EUR', '£': 'GBP' };
const lakhs = (n: number) => String(Math.round(n / 1e4) / 10);

/**
 * A pay range as people read it where the job is: "₹12–18 LPA" for rupees, "$120,000–$150,000" elsewhere.
 * `currency` is an ISO code or a symbol; with none, an Indian posting is assumed to be in rupees.
 */
export function formatSalary(min?: number | null, max?: number | null, currency?: string | null, country?: string | null): string | null {
  const lo = min || max;
  if (!lo) return null;
  const hi = min && max && max > min ? max : null;
  const raw = (currency || '').trim();
  const code = (CURRENCY_SYMBOL_CODE[raw] || raw || (country?.toUpperCase() === 'IN' ? 'INR' : '')).toUpperCase();
  // Annual rupees (12,00,000) or figures already in lakhs (12); monthly rupee amounts fall through to plain ₹.
  if (code === 'INR' && (lo >= 100_000 || lo < 1000)) {
    const l = (n: number) => (lo >= 100_000 ? lakhs(n) : String(n));
    return `₹${l(lo)}${hi ? `–${l(hi)}` : ''} LPA`;
  }
  let fmt: (n: number) => string;
  try {
    const nf = new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en', { style: 'currency', currency: code, maximumFractionDigits: 0 });
    fmt = (n) => nf.format(n);
  } catch {
    fmt = (n) => `${raw ? `${raw} ` : ''}${n.toLocaleString()}`;
  }
  return hi ? `${fmt(lo)}–${fmt(hi)}` : fmt(lo);
}

/** The URL when it is http or https, else undefined: stored or imported links are untrusted (javascript:, data: ...). */
export function safeHttpUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const t = url.trim();
  try {
    const u = new URL(t);
    return u.protocol === 'http:' || u.protocol === 'https:' ? t : undefined;
  } catch {
    return undefined;
  }
}
