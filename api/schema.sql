-- PostgreSQL Schema for Public Career-Agent API

CREATE TABLE jobs (
    id UUID PRIMARY KEY,
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    location TEXT,
    url TEXT UNIQUE NOT NULL,
    uploader_ip TEXT,
    is_flagged BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_jobs_created_at ON jobs(created_at DESC);

CREATE TABLE job_reports (
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    reporter_ip TEXT NOT NULL,
    reason TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (job_id, reporter_ip)
);

CREATE INDEX idx_job_reports_job ON job_reports(job_id);


CREATE TABLE allowed_domains (
    domain TEXT PRIMARY KEY,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO allowed_domains (domain) VALUES 
    ('myworkdayjobs.com'),
    ('greenhouse.io'),
    ('lever.co'),
    ('ashbyhq.com'),
    ('workable.com'),
    ('smartrecruiters.com'),
    ('icims.com'),
    ('oraclecloud.com'),
    ('gem.com'),
    ('mokahr.com'),
    ('amazon.jobs'),
    ('ibm.com'),
    ('bytedance.com'),
    ('tcsapps.com'),
    ('techmahindra.com'),
    ('capgemini.com'),
    ('allianz.com'),
    ('bmwgroup.com'),
    ('volkswagen-group.com'),
    ('infosys.com'),
    ('airbnb.com'),
    ('cognizant.com'),
    ('mastercard.com'),
    ('wipro.com'),
    ('coreweave.com'),
    ('databricks.com'),
    ('apple.com'),
    ('deloitte.com'),
    ('stability.ai'),
    ('stripe.com'),
    ('sumup.com'),
    ('accenture.com'),
    ('google.com'),
    ('scandit.com')
ON CONFLICT DO NOTHING;
