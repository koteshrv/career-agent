from sqlalchemy import Column, Integer, String, DateTime, Text, Boolean, UniqueConstraint
from sqlalchemy.sql import func
from backend.database.database import Base

class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (UniqueConstraint("url", name="ix_jobs_url"),)

    id = Column(Integer, primary_key=True, index=True)
    company = Column(String, index=True)
    title = Column(String, index=True)
    url = Column(String, index=True)
    location = Column(String, nullable=True)
    description = Column(Text, nullable=True)
    
    # New v3.0 ATS fields
    status = Column(String, default="NEW") # NEW, APPLIED, INTERVIEWING, REJECTED, IGNORED
    notes = Column(Text, nullable=True)
    cover_letter = Column(Text, nullable=True)
    tailored_resume = Column(Text, nullable=True)
    cold_email = Column(Text, nullable=True)
    match_score = Column(Integer, nullable=True)
    match_reason = Column(Text, nullable=True)
    external_id = Column(String, nullable=True)
    yoe = Column(String, nullable=True)
    
    score_match = Column(String, nullable=True)
    score_north_star = Column(String, nullable=True)
    score_comp = Column(String, nullable=True)
    score_culture = Column(String, nullable=True)
    score_red_flags = Column(String, nullable=True)
    legitimacy_tier = Column(String, nullable=True)
    fingerprint = Column(String, nullable=True)
    # Canonical registry fields (Phase 3 Crowdsourced Intelligence)
    job_fingerprint = Column(String, unique=True, index=True, nullable=True) # SHA256(canonical_url + "|" + normalized_title)
    apply_url = Column(String, nullable=True)
    ats_provider = Column(String, nullable=True) # 'greenhouse', 'lever', 'ashby', 'workday', etc.
    workplace_type = Column(String, default="onsite") # 'remote', 'hybrid', 'onsite'
    country_code = Column(String, nullable=True) # ISO 3166-1 alpha-2
    employment_type = Column(String, default="full_time") # 'full_time', 'contract', etc.
    raw_description = Column(Text, nullable=True) # Cleaned markdown/plaintext (<= 64KB)
    structured_metadata = Column(Text, nullable=True) # JSON string of StructuredMetadata (<= 16KB)
    last_verified_at = Column(DateTime(timezone=True), server_default=func.now())

    # Legacy score columns (for backward compatibility before v3.0 ATS)
    score_tech_stack = Column(String, nullable=True)
    score_experience = Column(String, nullable=True)
    score_domain = Column(String, nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
    applied_at = Column(DateTime(timezone=True), nullable=True)

    # Follow-up cadence (see backend/services/followups.py)
    last_follow_up_at = Column(DateTime(timezone=True), nullable=True)
    follow_up_count = Column(Integer, default=0)
    follow_up_snoozed_until = Column(DateTime(timezone=True), nullable=True)

    # Set once this job has been successfully pushed to the crowdsourcing API
    crowdsource_pushed_at = Column(DateTime(timezone=True), nullable=True)

    # Set once this job has been included in a Telegram match alert (never re-alerted)
    alerted_at = Column(DateTime(timezone=True), nullable=True)

class Settings(Base):
    __tablename__ = "settings"

    id = Column(Integer, primary_key=True, index=True)
    resume_text = Column(Text, nullable=True)
    excludes = Column(String, nullable=True)     # JSON array of excludes
    location_prefs = Column(String, nullable=True)
    onboarding_completed = Column(Boolean, default=False)

    telegram_chat_id = Column(String, nullable=True)
    telegram_bot_token = Column(String, nullable=True) # Encrypted
    telegram_alerts_enabled = Column(Boolean, default=True)
    healthcheck_ping_url = Column(String, nullable=True) # healthchecks.io-style dead-man's-switch URL
    gemini_api_key = Column(String, nullable=True) # Encrypted
    gemini_model = Column(String, default="gemini-2.5-flash, gemini-flash-latest, gemini-2.5-pro")
    cron_schedule = Column(String, default="0 */12 * * *")
    trash_retention_days = Column(Integer, default=30)
    active_companies = Column(String, nullable=True) # JSON array of active companies
    search_keywords = Column(String, nullable=True) # JSON array of search keywords
    extracted_keywords = Column(String, nullable=True) # JSON array of keywords extracted from resume
    target_roles = Column(String, nullable=True)
    base_salary_expectations = Column(String, nullable=True)
    profile_narrative = Column(Text, nullable=True)
    debug_logging_enabled = Column(Boolean, default=False)
    min_match_score = Column(Integer, default=50)
    alert_min_score = Column(Integer, default=75)   # Telegram match alerts at/above this score
    max_eval_per_run = Column(Integer, default=200)  # cap on auto-evaluated jobs per sync
    total_prompt_tokens = Column(Integer, default=0)
    total_candidate_tokens = Column(Integer, default=0)
    custom_guidelines = Column(String, nullable=True)
    model_telemetry = Column(String, nullable=True) # JSON object tracking per-model statistics
    api_key_tag = Column(String, nullable=True)
    max_pages = Column(Integer, default=3)
    
    # AI Provider routing
    ai_mode = Column(String, default="gemini") # "gemini", "cerebras", "ollama", "cli_<name>" (see ai_agent.ai_config_problem)
    openai_api_key = Column(String, nullable=True)
    anthropic_api_key = Column(String, nullable=True)
    grok_api_key = Column(String, nullable=True)
    ollama_url = Column(String, default="http://localhost:11434")
    ollama_model = Column(String, default="llama3")
    cerebras_api_key = Column(String, nullable=True) # Encrypted
    cerebras_model = Column(String, default="llama3.1-8b")

    # Crowdsourcing
    career_agent_cloud_token = Column(String, nullable=True)
    career_agent_account_email = Column(String, nullable=True)
    # Opt-in (False for new installs). Existing rows keep their stored value;
    # NULL counts as off — see crowdsourcing.sharing_enabled.
    crowdsourcing_enabled = Column(Boolean, default=False)
    # Delta-sync pull: check discovered job fingerprints against the central
    # registry before fetching full JDs, pre-filling structured_metadata.
    crowdsource_delta_sync = Column(Boolean, default=True)

class Knowledge(Base):
    __tablename__ = "knowledge"

    id = Column(String, primary_key=True, index=True) # UUID string
    text = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class SyncLog(Base):
    __tablename__ = "scraper_logs"

    id = Column(Integer, primary_key=True, index=True)
    timestamp = Column(DateTime(timezone=True), server_default=func.now())
    jobs_found = Column(Integer, default=0)
    status = Column(String) # "SUCCESS", "FAILED"
    error_message = Column(Text, nullable=True)
    trigger_source = Column(String, default="MANUAL") # "MANUAL", "CRON"
    detailed_logs = Column(Text, nullable=True) # JSON string of company logs
    raw_logs = Column(Text, nullable=True) # Full console output for this run

class ScraperHealth(Base):
    __tablename__ = "scraper_health"
    __table_args__ = (UniqueConstraint("provider_name", name="ix_scraper_health_provider"),)

    id = Column(Integer, primary_key=True, index=True)
    provider_name = Column(String, index=True)
    status = Column(String, default="OPERATIONAL") # OPERATIONAL, DEGRADED, BLOCKED, BROKEN
    error_message = Column(Text, nullable=True)
    last_run_at = Column(DateTime(timezone=True), nullable=True)
    last_success_at = Column(DateTime(timezone=True), nullable=True)
    consecutive_failures = Column(Integer, default=0)

class ProviderHealth(Base):
    __tablename__ = "provider_health"

    id = Column(Integer, primary_key=True, index=True)
    company = Column(String, unique=True, index=True)
    status = Column(String, default="UNKNOWN")  # LIVE, EMPTY, ERROR, UNKNOWN
    message = Column(String, nullable=True)
    last_checked = Column(DateTime, nullable=True)

class GeoLocation(Base):
    __tablename__ = "geo_locations"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, index=True, nullable=False)
    ascii_name = Column(String, index=True, nullable=True)
    alternate_names = Column(Text, nullable=True)
    feature_type = Column(String, index=True, default="city")
    country_code = Column(String(2), index=True, nullable=False)
    country_name = Column(String, index=True, nullable=False)
    admin1_code = Column(String, nullable=True, index=True)
    population = Column(Integer, default=0)
