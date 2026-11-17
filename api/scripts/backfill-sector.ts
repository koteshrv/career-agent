/**
 * Standalone backfill script for job sectors.
 *
 * Streams visible active jobs from Postgres using a server-side cursor,
 * runs detectSector on each row, and batches non-null sector updates
 * into Meilisearch via PUT /indexes/{index}/documents.
 *
 * DO NOT IMPORT THIS SCRIPT INTO THE APP.
 * Usage: npx tsx scripts/backfill-sector.ts
 */

import { Client } from 'pg';
import { detectSector } from '../src/sector';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL environment variable is required');
  process.exit(1);
}

const MEILI_URL = (process.env.MEILI_URL || 'http://localhost:7700').replace(/\/+$/, '');
const MEILI_KEY = process.env.MEILI_KEY || '';
const MEILI_INDEX = process.env.MEILI_INDEX || 'jobs';
const BATCH_SIZE = 5000;
const MAX_ENQUEUED_TASKS = 2;

async function waitForBackpressure(url: string, key: string, maxEnqueued = MAX_ENQUEUED_TASKS): Promise<void> {
  while (true) {
    try {
      const res = await fetch(`${url}/tasks?statuses=enqueued&limit=1`, {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
      });
      if (res.ok) {
        const json = (await res.json()) as { total?: number; results?: unknown[] };
        const count = typeof json.total === 'number' ? json.total : json.results?.length ?? 0;
        if (count < maxEnqueued) {
          return;
        }
      }
    } catch {
      // If task check fails temporarily, brief pause and retry
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function main(): Promise<void> {
  console.log(`Starting sector backfill to Meilisearch index '${MEILI_INDEX}' at ${MEILI_URL}`);

  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  const sectorCounts: Record<string, number> = {};
  let totalScanned = 0;
  let totalTagged = 0;

  try {
    await client.query('BEGIN');
    await client.query(`
      DECLARE job_cursor NO SCROLL CURSOR FOR
      SELECT id, title, company, skills,
             LEFT(COALESCE(cleaned_description, raw_description, ''), 3000) AS "desc"
      FROM jobs
      WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL
    `);

    while (true) {
      const { rows } = await client.query(`FETCH ${BATCH_SIZE} FROM job_cursor`);
      if (rows.length === 0) break;

      totalScanned += rows.length;

      const updates: Array<{ id: string; sector: string }> = [];

      for (const row of rows) {
        const sector = detectSector({
          title: row.title,
          company: row.company,
          skills: row.skills,
          desc: row.desc,
        });

        if (sector) {
          totalTagged++;
          sectorCounts[sector] = (sectorCounts[sector] || 0) + 1;
          updates.push({
            id: String(row.id),
            sector,
          });
        }
      }

      if (updates.length > 0) {
        await waitForBackpressure(MEILI_URL, MEILI_KEY);

        const res = await fetch(`${MEILI_URL}/indexes/${encodeURIComponent(MEILI_INDEX)}/documents`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...(MEILI_KEY ? { Authorization: `Bearer ${MEILI_KEY}` } : {}),
          },
          body: JSON.stringify(updates),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Meilisearch documents PUT failed (${res.status}): ${errText.slice(0, 300)}`);
        }
      }

      console.log(`Scanned ${totalScanned} jobs, tagged ${totalTagged} with sectors...`);
    }

    await client.query('CLOSE job_cursor');
    await client.query('COMMIT');

    console.log('\n=========================================');
    console.log('Sector backfill completed:');
    console.log(`Total visible jobs scanned: ${totalScanned}`);
    console.log(`Total jobs tagged: ${totalTagged}`);
    console.log('Sector distribution:');
    for (const [sector, count] of Object.entries(sectorCounts).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${sector}: ${count}`);
    }
    console.log('=========================================\n');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

// Only execute when run directly from the command line
if (require.main === module) {
  main().catch((err) => {
    console.error('Backfill failed:', err);
    process.exit(1);
  });
}
