/** Concurrent callers with the same key share one in-flight run; the entry goes when it settles, so errors are never cached. */
export function singleFlight<T>(flights: Map<string, Promise<unknown>>, key: string, run: () => Promise<T>): Promise<T> {
  const existing = flights.get(key);
  if (existing) return existing as Promise<T>;
  const p = run().finally(() => flights.delete(key));
  flights.set(key, p);
  return p;
}
