-- The crowdsourcing domain allow-list is gone (POST /v1/jobs takes any posting; board ingest checks the host in code).
DROP TABLE IF EXISTS allowed_domains;
