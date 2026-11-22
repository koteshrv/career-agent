-- 0090: logo waterfall metadata. low_res = best available image is under 64px (the endpoint 404s it unless ?allow_low=1);
-- width/height = stored webp size; via = waterfall tier that won (override|wikidata|simpleicons|site|google). Additive, no rewrite.
SET LOCAL lock_timeout = '5s';
ALTER TABLE company_logos ADD COLUMN IF NOT EXISTS low_res BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE company_logos ADD COLUMN IF NOT EXISTS width INTEGER;
ALTER TABLE company_logos ADD COLUMN IF NOT EXISTS height INTEGER;
ALTER TABLE company_logos ADD COLUMN IF NOT EXISTS via TEXT;
