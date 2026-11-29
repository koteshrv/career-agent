-- 0018: two-stage ranking (src/saas/embed.ts, src/saas/matching.ts). Stage 1 ranks every active job per user by
-- cosine similarity between a job embedding and a profile embedding (pgvector); stage 2 is the existing LLM score
-- for the top few. Without pgvector the matcher keeps its keyword path, so nothing here may fail on a server that
-- lacks the extension: ensure_vector_schema() creates the extension and tables only when it can, and is called
-- again on every boot (src/migrate.ts), so moving to the pgvector/pgvector image later needs no new migration.

-- The embedding cron's spend has no user: it is logged with user_id NULL and still counts toward the global budget.
ALTER TABLE ai_requests ALTER COLUMN user_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION ensure_vector_schema() RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
            RETURN false;  -- e.g. postgres:16-alpine
        END IF;
        BEGIN
            CREATE EXTENSION IF NOT EXISTS vector;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'pgvector is installed but CREATE EXTENSION vector failed (%); ranking stays on keywords', SQLERRM;
            RETURN false;
        END;
    END IF;

    -- input_hash: what the embedding was made from (see EMBED_INPUT_HASH in src/saas/embed.ts), so a changed job is
    -- embedded again.
    CREATE TABLE IF NOT EXISTS job_embeddings (
        job_id UUID PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dims INT NOT NULL,
        embedding vector(768) NOT NULL,
        input_hash TEXT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_job_embeddings_hnsw ON job_embeddings USING hnsw (embedding vector_cosine_ops);
    -- EMBED_DAILY_MAX counts today's rows.
    CREATE INDEX IF NOT EXISTS idx_job_embeddings_created ON job_embeddings(created_at);

    CREATE TABLE IF NOT EXISTS profile_embeddings (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        embedding vector(768) NOT NULL,
        profile_hash TEXT NOT NULL,          -- sha256 of the embedded profile text
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    RETURN true;
END
$fn$;

SELECT ensure_vector_schema();
