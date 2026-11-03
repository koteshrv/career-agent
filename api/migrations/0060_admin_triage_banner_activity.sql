-- 0060: admin triage, site banner, activity timeline. Additive and idempotent.

-- 1. Report triage (src/saas/feedback.ts, GET/PATCH /v1/admin/reports). Both report tables get a status, an internal
-- note and who/when handled it. job_reports had a composite key only, so it gains an id the admin can address.
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed'));
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS handled_by TEXT;
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS handled_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed'));
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS handled_by TEXT;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS handled_at TIMESTAMP WITH TIME ZONE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_reports_id ON job_reports(id);
CREATE INDEX IF NOT EXISTS idx_app_feedback_status ON app_feedback(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_reports_status ON job_reports(status, created_at DESC);
-- Everything the owner had already opened the Reports tab for (the old "reports_seen" marker) starts as seen, not new.
UPDATE app_feedback SET status = 'seen' WHERE status = 'new'
  AND created_at <= COALESCE((SELECT MAX(created_at) FROM admin_audit WHERE action = 'reports_seen'), 'epoch');
UPDATE job_reports SET status = 'seen' WHERE status = 'new'
  AND created_at <= COALESCE((SELECT MAX(created_at) FROM admin_audit WHERE action = 'reports_seen'), 'epoch');

-- 2. Site-wide banner: one row (id = 1). rev comes from a sequence so a re-set banner is never mistaken for a dismissed one.
CREATE SEQUENCE IF NOT EXISTS announcement_rev_seq;
CREATE TABLE IF NOT EXISTS announcements (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    rev BIGINT NOT NULL,
    text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
    link_href TEXT,
    link_label TEXT,
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning')),
    starts_at TIMESTAMP WITH TIME ZONE,
    ends_at TIMESTAMP WITH TIME ZONE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by TEXT,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Activity timeline (GET /v1/admin/users/:id/activity): the two sources with no per-user index.
-- On the production replica (Pi) these two must also be created by hand, indexes do not replicate.
CREATE INDEX IF NOT EXISTS idx_app_feedback_user ON app_feedback(user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_audit_target ON admin_audit(target, id DESC);
