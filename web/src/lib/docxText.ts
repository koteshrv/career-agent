/**
 * The text of a .docx, read in this browser: a .docx is a zip whose word/document.xml holds the body. The zip's
 * central directory gives the entry; the platform's DecompressionStream inflates it. Paragraphs become lines.
 * ponytail: body only (no headers, footers or text boxes); enough for a resume, which keeps its content in the body.
 */
export async function docxText(data: ArrayBuffer): Promise<string> {
  const v = new DataView(data);
  let eocd = -1;
  for (let i = data.byteLength - 22; i >= Math.max(0, data.byteLength - 66_000); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This is not a Word (.docx) file.');
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const names = new TextDecoder();
  for (let n = 0; n < count && v.getUint32(at, true) === 0x02014b50; n++) {
    const method = v.getUint16(at + 10, true);
    const size = v.getUint32(at + 20, true);
    const nameLen = v.getUint16(at + 28, true);
    const skip = nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    const name = names.decode(new Uint8Array(data, at + 46, nameLen));
    if (name === 'word/document.xml') {
      const local = v.getUint32(at + 42, true);
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const raw = new Uint8Array(data, start, size);
      const xml = method === 0
        ? names.decode(raw)
        : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      return xmlText(xml);
    }
    at += 46 + skip;
  }
  throw new Error('This Word file has no document body.');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** WordprocessingML to plain text: a line per paragraph, tabs and breaks kept. */
export const xmlText = (xml: string) =>
  xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ENTITIES[e])
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
