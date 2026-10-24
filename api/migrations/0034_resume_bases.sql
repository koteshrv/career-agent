-- 0034: several named base resumes per user, and tailored versions linked to the base they came from.
-- resumes already allows many rows per user (one is_primary, the default); this adds a name (existing rows are named
-- after their file, so every stored resume stays as it was and keeps being the default), the structured content that
-- tailoring edits (`data`, a src/saas/resume.ts Resume; NULL until the web fills it), and on documents the base resume
-- a tailored PDF was made from. Uploads may now also be .docx, .txt/.md or .tex (content_type says which).

ALTER TABLE resumes ADD COLUMN IF NOT EXISTS name TEXT;
UPDATE resumes SET name = COALESCE(NULLIF(regexp_replace(filename, '\.[A-Za-z0-9]{1,5}$', ''), ''), 'Resume') WHERE name IS NULL;
ALTER TABLE resumes ALTER COLUMN name SET DEFAULT 'Resume', ALTER COLUMN name SET NOT NULL;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS data JSONB;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS resume_id UUID REFERENCES resumes(id) ON DELETE SET NULL;
