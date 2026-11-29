-- 0088: record anonymous visitor id and approximate location on product_events.
-- visitor_id, country, region, city are nullable with no default (catalog-only, no table rewrite).
SET LOCAL lock_timeout = '10s';
ALTER TABLE product_events
  ADD COLUMN IF NOT EXISTS visitor_id UUID,
  ADD COLUMN IF NOT EXISTS country TEXT,
  ADD COLUMN IF NOT EXISTS region TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT;

CREATE INDEX IF NOT EXISTS idx_product_events_visitor ON product_events (visitor_id, at DESC) WHERE visitor_id IS NOT NULL;
