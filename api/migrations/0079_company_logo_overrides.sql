-- 0079_company_logo_overrides: direct image URL overrides for company logos (src/logos.ts).
-- Company names mapping to direct official image URLs, bypassing broken favicons/scraping.
-- Additive and idempotent.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS company_logo_overrides (
    company_key VARCHAR(120) PRIMARY KEY,
    image_url TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO company_logo_overrides (company_key, image_url)
VALUES
    ('bajaj finserv', 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg'),
    ('bajaj finserv limited', 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg'),
    ('larsen & toubro', 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png'),
    ('l&t', 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png'),
    ('macy''s', 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg'),
    ('macys', 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg'),
    ('equitas', 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png'),
    ('equitas small finance bank', 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png')
ON CONFLICT (company_key) DO UPDATE SET image_url = EXCLUDED.image_url;
