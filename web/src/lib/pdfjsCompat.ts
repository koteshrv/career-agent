/**
 * Safari / iOS WebKit prior to 27 lacks `ReadableStream.prototype[Symbol.asyncIterator]`, causing
 * `pdfjs-dist` (`for await ... of readableStream` in `getTextContent()` and signature decoding) to
 * throw `TypeError: undefined is not a function (near '...e of t...')` across all iOS browsers.
 */
export function ensureReadableStreamAsyncIterator(
  StreamCtor: typeof ReadableStream | undefined = typeof ReadableStream !== 'undefined' ? ReadableStream : undefined,
): void {
  if (!StreamCtor) return;
  const proto = StreamCtor.prototype as unknown as Record<symbol, unknown>;
  if (typeof proto[Symbol.asyncIterator] === 'function') return;
  try {
    proto[Symbol.asyncIterator] = async function* (this: ReadableStream) {
      const reader = this.getReader();
      let finished = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            return;
          }
          yield value;
        }
      } finally {
        if (!finished) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    };
  } catch {
    // Frozen prototype in a hardened runtime: readPdfPageText below still reads via getReader().
  }
}

export type PdfTextItem = { str: string; hasEOL?: boolean } | { type: string };
export type PdfTextChunk = { items: PdfTextItem[] };
export type PdfTextPage = {
  streamTextContent?: () => ReadableStream<PdfTextChunk>;
  getTextContent: () => Promise<PdfTextChunk>;
  _transport?: { _htmlForXfa?: boolean };
};

/**
 * Extracts text items from a pdf.js page without relying on `for await ... of ReadableStream`,
 * falling back to `getTextContent()` for XFA forms or environments without `streamTextContent()`.
 */
export async function readPdfPageText(page: PdfTextPage): Promise<string> {
  const items: PdfTextItem[] = [];
  if (!page._transport?._htmlForXfa && typeof page.streamTextContent === 'function') {
    const reader = page.streamTextContent().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.items) items.push(...value.items);
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const content = await page.getTextContent();
    items.push(...content.items);
  }
  return items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(' ');
}
