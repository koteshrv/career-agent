-- 0053_autofill_reports: form fields the extension's autofill could not fill, as it reports them (opt-in on the
-- extension side). Structure only: the label, the control's attributes and option labels, never a value. One row per
-- (host, label, canonical, reason); `count` says how many times it was reported.
CREATE TABLE IF NOT EXISTS autofill_reports (
    id BIGSERIAL PRIMARY KEY,
    ats TEXT NOT NULL,
    host TEXT NOT NULL,
    path TEXT NOT NULL,                  -- query and fragment stripped, id-like segments generalised to :id
    label TEXT NOT NULL,
    canonical TEXT NOT NULL DEFAULT '',  -- the canonical key the field mapped to, '' for none
    reason TEXT NOT NULL,
    field JSONB NOT NULL DEFAULT '{}'::jsonb, -- { type, tag, role, autocomplete, name, id, options, required }
    ext_version TEXT,
    count INT NOT NULL DEFAULT 1,
    first_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (host, label, canonical, reason)
);
CREATE INDEX IF NOT EXISTS idx_autofill_reports_seen ON autofill_reports(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_autofill_reports_ats ON autofill_reports(ats, reason);
