-- 0064: feed snapshots (src/feedSnapshots.ts). The first 2001 ranked job ids of each broad feed key (country x workplace x
-- posted-within x the default "diverse" order), rebuilt by POST /v1/cron/feed-snapshots on the primary and replicated to
-- a small server, so a feed page is a 51-row primary-key range instead of ranking every matching job.
-- New tables only: no lock on jobs, and no foreign key to it (a closed job is filtered at read time). A logical replica
-- needs the same DDL by hand (PI_DDL_SNAP.sql): logical replication does not copy DDL. Idempotent.
SET LOCAL lock_timeout = '15s';

CREATE TABLE IF NOT EXISTS feed_snapshot_meta (
    key TEXT PRIMARY KEY,                 -- "<country>|<workplace>|<days>", e.g. "IN|remote|7", "||0" = no filter
    built_at TIMESTAMP WITH TIME ZONE NOT NULL,
    n INT NOT NULL,                       -- rows stored (< 2001 means the list is complete)
    digest TEXT NOT NULL                  -- md5 of the ordered ids: an unchanged list is not rewritten
);
CREATE TABLE IF NOT EXISTS feed_snapshot_rows (
    key TEXT NOT NULL,
    pos INT NOT NULL,                     -- 0-based rank
    job_id UUID NOT NULL,
    posted_at TIMESTAMP WITH TIME ZONE,   -- COALESCE(posted_at, created_at) of the job when ranked
    PRIMARY KEY (key, pos)
);
