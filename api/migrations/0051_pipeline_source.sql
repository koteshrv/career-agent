-- 0051_pipeline_source: where a pipeline entry was first created: 'extension' (the extension's bearer), 'web', 'import'.
-- NULL is every row from before this column: unknown. Counted by GET /v1/pipeline (extension.month / extension.total).
ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS source TEXT;
