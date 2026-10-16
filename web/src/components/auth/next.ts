/** The `?next=` return path, limited to same-site paths so it cannot be used as an open redirect. */
export function safeNext(raw: string | null | undefined, fallback = '/jobs'): string {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') ? raw : fallback;
}
