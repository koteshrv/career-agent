import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportApplicationsToXlsx, parseXlsxFile } from '../src/lib/xlsx.ts';

test('xlsx: an escaped entity round-trips as text, not decoded twice', async () => {
  const company = 'A &lt; B & <C>';
  const blob = await exportApplicationsToXlsx([{ id: '1', company, title: 'Dev', status: 'saved', dateAdded: '2026-01-01', url: '' } as never]);
  const rows = await parseXlsxFile(new Uint8Array(await blob.arrayBuffer()));
  assert.ok(rows.flat().includes(company), JSON.stringify(rows));
});
