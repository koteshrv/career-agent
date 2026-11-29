import { getPinsStore, setPins, usePinsStore } from './profileStorage';

/** Postings pinned to For you by hand, on top of what the search defaults bring in. Ids only, kept in the account. */
export const getPins = (): string[] => getPinsStore();

export function togglePin(id: string): boolean {
  const pins = getPins();
  const next = pins.includes(id) ? pins.filter((p) => p !== id) : [id, ...pins].slice(0, 200);
  setPins(next);
  return next.includes(id);
}

export const usePins = (): string[] => usePinsStore();
