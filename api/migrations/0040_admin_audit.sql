-- 0040: the owner's admin area (src/saas/admin.ts, /v1/admin/*). Every admin write lands here: who, what, on what, and the
-- details (amounts, reasons, counts). Additive; nothing reads it but GET /v1/admin/audit and the unread-reports count
-- (action 'reports_seen').
CREATE TABLE IF NOT EXISTS admin_audit (
    id BIGSERIAL PRIMARY KEY,
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at DESC);
