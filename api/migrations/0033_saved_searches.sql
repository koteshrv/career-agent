-- 0033: saved searches (POST/GET/DELETE /v1/searches, src/saas/searches.ts): the GET /v1/jobs query a user saved, to
-- power alerts later. The cap of 20 per user is enforced by the route. 0032 is reserved for feat/job-groups (renumbered
-- from its 0031); 0031 is the title index. Additive only.
CREATE TABLE IF NOT EXISTS saved_searches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(80),
    params JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_saved_searches_user ON saved_searches(user_id, created_at DESC);
