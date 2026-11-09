import type { TrackedApplication } from '../types/tracker.ts';
import { STATUS_CONFIG } from '../types/tracker.ts';
import {
  EXPORT_COLUMNS,
  neutralizeFormula,
  unneutralizeFormula,
} from './trackerIo.ts';

// ---------------------------------------------------------------- CRC32 & Zip Writer

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  data: string | Uint8Array;
}

export function buildZip(files: ZipEntryInput[]): Uint8Array {
  const enc = new TextEncoder();
  const entries: Array<{
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
    size: number;
    localHeader: Uint8Array;
  }> = [];

  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const nameBytes = enc.encode(f.name);
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(localHeader.buffer);
    view.setUint32(0, 0x04034b50, true); // Local file header signature
    view.setUint16(4, 20, true); // Version needed to extract (2.0)
    view.setUint16(6, 0x0800, true); // General purpose bit flag (UTF-8 filename)
    view.setUint16(8, 0, true); // Compression method: 0 (Store)
    view.setUint32(10, 0, true); // Last mod time & date
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true); // Compressed size
    view.setUint32(22, data.length, true); // Uncompressed size
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    entries.push({
      nameBytes,
      data,
      crc,
      offset,
      size: data.length,
      localHeader,
    });

    offset += localHeader.length + data.length;
  }

  const cdOffset = offset;
  const cdEntries: Uint8Array[] = [];

  for (const e of entries) {
    const cd = new Uint8Array(46 + e.nameBytes.length);
    const view = new DataView(cd.buffer);
    view.setUint32(0, 0x02014b50, true); // Central directory header signature
    view.setUint16(4, 20, true); // Version made by
    view.setUint16(6, 20, true); // Version needed to extract
    view.setUint16(8, 0x0800, true); // Flags (UTF-8)
    view.setUint16(10, 0, true); // Compression method 0
    view.setUint32(12, 0, true); // Last mod time/date
    view.setUint32(16, e.crc, true);
    view.setUint32(20, e.size, true); // Compressed size
    view.setUint32(24, e.size, true); // Uncompressed size
    view.setUint16(28, e.nameBytes.length, true);
    view.setUint16(30, 0, true); // Extra field length
    view.setUint16(32, 0, true); // Comment length
    view.setUint16(34, 0, true); // Disk number start
    view.setUint16(36, 0, true); // Internal attributes
    view.setUint32(38, 0, true); // External attributes
    view.setUint32(42, e.offset, true); // Relative offset of local header
    cd.set(e.nameBytes, 46);

    cdEntries.push(cd);
    offset += cd.length;
  }

  const cdSize = offset - cdOffset;
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true); // EOCD signature
  eocdView.setUint16(4, 0, true); // Disk number
  eocdView.setUint16(6, 0, true); // Start disk
  eocdView.setUint16(8, entries.length, true); // Total records on this disk
  eocdView.setUint16(10, entries.length, true); // Total records
  eocdView.setUint32(12, cdSize, true); // Size of central directory
  eocdView.setUint32(16, cdOffset, true); // Offset of CD
  eocdView.setUint16(20, 0, true); // Comment length

  const totalLength = offset + 22;
  const out = new Uint8Array(totalLength);
  let p = 0;
  for (const e of entries) {
    out.set(e.localHeader, p);
    p += e.localHeader.length;
    out.set(e.data, p);
    p += e.data.length;
  }
  for (const cd of cdEntries) {
    out.set(cd, p);
    p += cd.length;
  }
  out.set(eocd, p);

  return out;
}

// ---------------------------------------------------------------- Zip Reader

export async function readZipEntries(buffer: Uint8Array): Promise<Record<string, Uint8Array>> {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // Search backwards from end for End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('Not a valid zip or Excel file.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const files: Record<string, Uint8Array> = {};
  let p = cdOffset;
  const dec = new TextDecoder();

  for (let e = 0; e < entryCount; e++) {
    if (p + 46 > buffer.length) break;
    if (view.getUint32(p, true) !== 0x02014b50) break;

    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localHeaderOffset = view.getUint32(p + 42, true);

    const name = dec.decode(buffer.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    const localView = new DataView(buffer.buffer, buffer.byteOffset + localHeaderOffset);
    if (localView.getUint32(0, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = localView.getUint16(26, true);
    const localExtraLen = localView.getUint16(28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = buffer.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      // Stored (no compression)
      files[name] = slice;
    } else if (method === 8) {
      // Deflate
      if (typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(slice as unknown as BufferSource);
        writer.close();
        const chunks: Uint8Array[] = [];
        const reader = ds.readable.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
        const total = chunks.reduce((acc, c) => acc + c.length, 0);
        const merged = new Uint8Array(total);
        let cur = 0;
        for (const c of chunks) {
          merged.set(c, cur);
          cur += c.length;
        }
        files[name] = merged;
      } else {
        throw new Error('DecompressionStream is not supported in this runtime.');
      }
    } else {
      throw new Error(`Unsupported zip compression method: ${method}`);
    }
  }

  return files;
}

// ---------------------------------------------------------------- OpenXML Helpers

function escapeXml(str: string): string {
  return str
    .replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function colName(index: number): string {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - m) / 26);
  }
  return s;
}

export function colIndex(colStr: string): number {
  let idx = 0;
  const upper = colStr.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return idx - 1;
}

// ---------------------------------------------------------------- Export XLSX

export async function exportApplicationsToXlsx(
  apps: TrackedApplication[],
  evaluations?: Record<string, { score: number }>
): Promise<Blob> {
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Pipeline" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  // Build sheet1.xml
  const rowsXml: string[] = [];

  // Header row (Row 1)
  const headerCells = EXPORT_COLUMNS.map((h, col) => {
    const ref = `${colName(col)}1`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(h)}</t></is></c>`;
  }).join('');
  rowsXml.push(`<row r="1">${headerCells}</row>`);

  // Data rows (Rows 2..N)
  apps.forEach((app, rowIdx) => {
    const r = rowIdx + 2;
    const stageLabel = STATUS_CONFIG[app.status]?.label ?? app.status;
    const matchScore =
      evaluations && app.id in evaluations
        ? Math.round(evaluations[app.id].score * 20)
        : null;
    const appliedDate = app.appliedDate ? app.appliedDate.slice(0, 10) : '';
    const updatedAt = app.updatedAt ? app.updatedAt.slice(0, 10) : '';

    const cellValues: Array<string | number | null> = [
      app.company,
      app.title,
      stageLabel,
      appliedDate,
      app.url,
      app.location ?? '',
      app.salary ?? '',
      app.notes ?? '',
      matchScore,
      updatedAt,
    ];

    const cells = cellValues
      .map((val, col) => {
        const ref = `${colName(col)}${r}`;
        if (val === null || val === undefined || val === '') return '';
        if (typeof val === 'number') {
          return `<c r="${ref}"><v>${val}</v></c>`;
        }
        const text = neutralizeFormula(String(val));
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
      })
      .filter(Boolean)
      .join('');

    rowsXml.push(`<row r="${r}">${cells}</row>`);
  });

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    ${rowsXml.join('\n    ')}
  </sheetData>
</worksheet>`;

  const zipBytes = buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
  ]);

  return new Blob([zipBytes as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

// ---------------------------------------------------------------- Parse XLSX

export async function parseXlsxFile(buffer: Uint8Array): Promise<string[][]> {
  const files = await readZipEntries(buffer);
  const dec = new TextDecoder();

  // Find shared strings if present
  const sharedStrings: string[] = [];
  const sstBytes = files['xl/sharedStrings.xml'] || files['xl/SharedStrings.xml'];
  if (sstBytes) {
    const sstXml = dec.decode(sstBytes);
    // Parse <si>...</si> entries
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let match: RegExpExecArray | null;
    while ((match = siRegex.exec(sstXml)) !== null) {
      const siContent = match[1];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let text = '';
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(siContent)) !== null) {
        text += tMatch[1];
      }
      sharedStrings.push(
        text
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
      );
    }
  }

  // Find the first worksheet
  let sheetBytes: Uint8Array | undefined;
  for (const name of Object.keys(files)) {
    if (name.startsWith('xl/worksheets/') && name.endsWith('.xml')) {
      sheetBytes = files[name];
      break;
    }
  }

  if (!sheetBytes) {
    throw new Error('No worksheets found in the Excel workbook.');
  }

  const sheetXml = dec.decode(sheetBytes);
  const rows: string[][] = [];

  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowContent = rowMatch[1];
    const cells: Array<{ col: number; val: string }> = [];

    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cellMatch[1] ?? cellMatch[3] ?? '';
      const body = cellMatch[2] ?? '';

      const rMatch = attrs.match(/\br="([A-Z]+)(\d+)"/i);
      if (!rMatch) continue;

      const col = colIndex(rMatch[1]);
      const typeMatch = attrs.match(/\bt="([a-zA-Z]+)"/i);
      const type = typeMatch ? typeMatch[1] : '';

      let val = '';
      if (type === 's') {
        // Shared string index
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vMatch) {
          const sstIdx = parseInt(vMatch[1], 10);
          val = sharedStrings[sstIdx] ?? '';
        }
      } else if (type === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        if (tMatch) {
          val = tMatch[1];
        }
      } else if (type === 'b') {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        val = vMatch && vMatch[1] === '1' ? 'TRUE' : 'FALSE';
      } else {
        // Number or formula string
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vMatch) {
          val = vMatch[1];
        }
      }

      val = val
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");

      cells.push({ col, val: unneutralizeFormula(val.trim()) });
    }

    if (cells.length > 0) {
      const maxCol = Math.max(...cells.map((c) => c.col));
      const rowArr = new Array<string>(maxCol + 1).fill('');
      for (const c of cells) {
        rowArr[c.col] = c.val;
      }
      if (rowArr.some((x) => x !== '')) {
        rows.push(rowArr);
      }
    }
  }

  return rows;
}
