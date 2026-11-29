import { AsyncLocalStorage } from 'node:async_hooks';

/** One request's timing marks, carried by AsyncLocalStorage so deep code (stage 1, the caches) can add to them without a request argument. */
export const timingStore = new AsyncLocalStorage<{ start: number; marks: string[] }>();

const ms = (since: number) => (performance.now() - since).toFixed(1);

/** Adds a Server-Timing metric for the current request: `name;desc=...`. No-op outside a request. */
export function mark(name: string, desc: string): void {
  timingStore.getStore()?.marks.push(`${name};desc=${desc}`);
}

/** Runs `run` and records its duration as a Server-Timing metric of the current request. */
export async function timed<T>(name: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await run();
  } finally {
    timingStore.getStore()?.marks.push(`${name};dur=${ms(start)}`);
  }
}

/** The Server-Timing value so far (`total` first), or null outside a request. */
export function timingHeader(): string | null {
  const s = timingStore.getStore();
  return s ? [`total;dur=${ms(s.start)}`, ...s.marks].join(', ') : null;
}
