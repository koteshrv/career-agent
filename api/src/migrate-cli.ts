import { migrate } from './migrate';

// Runs the boot migrations against another database, e.g. the Pi's logical-replication subscriber, which must get
// each DDL before the primary does. Usage: npm run migrate:cli -- <url>   (or MIGRATE_DATABASE_URL=<url>)
const url = process.argv[2] || process.env.MIGRATE_DATABASE_URL;
if (!url) {
  console.error('Usage: migrate-cli <database-url>  (or set MIGRATE_DATABASE_URL)');
  process.exit(2);
}
migrate(url).then(
  (ran) => { console.log(ran.length ? `Applied: ${ran.join(', ')}` : 'Up to date'); process.exit(0); },
  (err) => { console.error('Migration failed:', err.message); process.exit(1); },
);
