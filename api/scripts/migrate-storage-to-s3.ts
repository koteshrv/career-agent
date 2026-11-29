// One-off: uploads every file under STORAGE_DIR to the S3 bucket under the same key (its path relative to STORAGE_DIR),
// which is the key the code reads. Objects are already encrypted at rest, so bytes go up as they are. Safe to re-run:
// a PUT of the same key and bytes just overwrites. Leaves the local files in place.
//   STORAGE_DIR=./storage S3_ENDPOINT=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... S3_REGION=us-east-1 \
//     npx tsx scripts/migrate-storage-to-s3.ts
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { store } from '../src/saas/storage';

async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

async function main() {
  if (!process.env.S3_ENDPOINT || !process.env.S3_BUCKET) throw new Error('Set S3_ENDPOINT and S3_BUCKET (and the key pair): without them store() is the local disk.');
  const root = path.resolve(process.env.STORAGE_DIR || path.join('.data', 'storage'));
  let n = 0;
  for await (const file of walk(root)) {
    const key = path.relative(root, file).split(path.sep).join('/');
    await store().put(key, await readFile(file));
    n++;
    console.log(`uploaded ${key}`);
  }
  console.log(`${n} file(s) uploaded from ${root}`);
}

main().then(() => process.exit(0), (err) => { console.error(err.message); process.exit(1); });
