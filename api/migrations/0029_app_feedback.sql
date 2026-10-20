-- 0029: user reports (bug, bad job, idea) from POST /v1/feedback, signed in or anonymous (src/saas/feedback.ts).
-- The owner reads them, merged with job_reports, at GET /v1/admin/reports. Additive only.
CREATE TABLE IF NOT EXISTS app_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('bug', 'job', 'idea', 'other')),
    message TEXT NOT NULL,
    page_url TEXT,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    contact_email VARCHAR(254),
    ip_hash VARCHAR(64) NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_app_feedback_created ON app_feedback(created_at DESC);
