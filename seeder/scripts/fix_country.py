"""Sets jobs.country_code to what the location says. Rows the India gate kept for their text were forced to IN ("Memphis, TN" was
India), so every IN row is re-derived from its location. Dry run unless --apply; only rows whose answer changes are touched."""
import argparse, collections, os, sys
sys.path.insert(0, os.environ.get("SEEDER_DIR", "."))
from database import pg
from database.geo import infer_country

ap = argparse.ArgumentParser(); ap.add_argument("--apply", action="store_true"); a = ap.parse_args()
conn = pg.connect()
with conn.cursor() as cur:
    cur.execute("SELECT location, count(*) FROM jobs WHERE country_code = 'IN' GROUP BY location")
    locs = cur.fetchall()
change = collections.defaultdict(list); moved = collections.Counter()
for loc, n in locs:
    cc = infer_country(loc)[0]
    if cc != "IN":
        change[cc].append(loc); moved[cc] += n
print("rows moving:", sum(moved.values()), moved.most_common(12))
if a.apply:
    import time
    for cc, ls in change.items():
        for i in range(0, len(ls), 200):  # small committed batches: the loader and enricher write the same table, so a long transaction deadlocks with them
            for attempt in range(8):
                try:
                    with conn.cursor() as cur:
                        cur.execute("UPDATE jobs SET country_code = %s WHERE country_code = 'IN' AND location = ANY(%s)", (cc, ls[i:i + 200]))
                    conn.commit(); break
                except Exception as e:
                    conn.rollback(); time.sleep(2 + attempt * 2)
            else:
                print("gave up on a batch", cc, i)
    print("applied")
