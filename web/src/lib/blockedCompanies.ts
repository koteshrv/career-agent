/**
 * Storage and helpers for user-blocked companies.
 * Kept strictly in localStorage (zero-PII / zero-auth, never sent to the server).
 */
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'careeragent_blocked_companies';
const BLOCKED_EVENT = 'careeragent_blocked_companies_updated';

function readStorage(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

let cached: string[] = readStorage();

function writeStorage(next: string[]): void {
  // Deduplicate case-insensitively, keeping the first casing
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const item of next) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    deduped.push(trimmed);
  }
  cached = deduped;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(deduped));
    } catch {
      // Ignore quota/private mode errors
    }
    window.dispatchEvent(new Event(BLOCKED_EVENT));
  }
}

export function getBlockedCompanies(): string[] {
  return cached;
}

export function addBlockedCompany(company: string): void {
  const trimmed = company.trim();
  if (!trimmed) return;
  if (isCompanyBlocked(trimmed, cached)) return;
  writeStorage([trimmed, ...cached]);
}

export function removeBlockedCompany(company: string): void {
  const lower = company.trim().toLowerCase();
  writeStorage(cached.filter((c) => c.trim().toLowerCase() !== lower));
}

export function clearBlockedCompanies(): void {
  writeStorage([]);
}

export function isCompanyBlocked(company?: string | null, blocked: string[] = cached): boolean {
  if (!company || !blocked.length) return false;
  const target = company.trim().toLowerCase();
  return blocked.some((b) => b.trim().toLowerCase() === target);
}

export function filterBlockedJobs<T extends { company: string }>(jobs: T[], blocked: string[] = cached): T[] {
  if (!blocked.length) return jobs;
  return jobs.filter((job) => !isCompanyBlocked(job.company, blocked));
}

const subscribe = (callback: () => void) => {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(BLOCKED_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(BLOCKED_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
};

export function useBlockedCompanies(): [
  string[],
  {
    addBlockedCompany: (company: string) => void;
    removeBlockedCompany: (company: string) => void;
    clearBlockedCompanies: () => void;
  }
] {
  const list = useSyncExternalStore(subscribe, getBlockedCompanies, () => []);
  return [list, { addBlockedCompany, removeBlockedCompany, clearBlockedCompanies }];
}
