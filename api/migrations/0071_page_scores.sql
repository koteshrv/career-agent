-- Fit scores for postings that are not in `jobs` (scored from the extension on a company site, LinkedIn, Naukri), with the text read.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS user_page_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT,
    description TEXT,
    score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
    verdict TEXT,
    reason TEXT,
    matches JSONB NOT NULL DEFAULT '[]',
    gaps JSONB NOT NULL DEFAULT '[]',
    scored_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_user_page_scores_scored_at ON user_page_scores(scored_at);
