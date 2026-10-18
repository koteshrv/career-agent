from pydantic import AfterValidator, BaseModel, computed_field
from typing import Annotated, Optional, List
from datetime import datetime, timezone


def as_utc(value):
    """SQLite hands back naive datetimes; the ones written by server_default
    CURRENT_TIMESTAMP or datetime.now(timezone.utc) are UTC, so say so — the UI
    otherwise reads them as local time."""
    return value.replace(tzinfo=timezone.utc) if isinstance(value, datetime) and value.tzinfo is None else value


# Serialises as ISO-8601 with "Z".
UTCDateTime = Annotated[datetime, AfterValidator(as_utc)]

class LoginRequest(BaseModel):
    username: str
    password: str

class BulkStatusRequest(BaseModel):
    ids: List[int]
    status: str

class BulkIdsRequest(BaseModel):
    ids: List[int]

class JobBase(BaseModel):
    company: str
    title: str
    url: str
    location: Optional[str] = None
    description: Optional[str] = None
    job_fingerprint: Optional[str] = None
    apply_url: Optional[str] = None
    ats_provider: Optional[str] = None
    workplace_type: Optional[str] = "onsite"
    country_code: Optional[str] = None
    employment_type: Optional[str] = "full_time"
    raw_description: Optional[str] = None
    structured_metadata: Optional[str] = None
    last_verified_at: Optional[datetime] = None

class JobCreate(JobBase):
    pass

class JobUpdate(BaseModel):
    company: Optional[str] = None
    title: Optional[str] = None
    location: Optional[str] = None
    status: Optional[str] = None
    notes: Optional[str] = None
    description: Optional[str] = None
    cover_letter: Optional[str] = None
    tailored_resume: Optional[str] = None
    cold_email: Optional[str] = None
    match_score: Optional[int] = None
    match_reason: Optional[str] = None
    external_id: Optional[str] = None
    yoe: Optional[str] = None
    score_match: Optional[str] = None
    score_north_star: Optional[str] = None
    score_comp: Optional[str] = None
    score_culture: Optional[str] = None
    score_red_flags: Optional[str] = None
    legitimacy_tier: Optional[str] = None
    fingerprint: Optional[str] = None
    # Legacy fields
    score_tech_stack: Optional[str] = None
    score_experience: Optional[str] = None
    score_domain: Optional[str] = None
    applied_at: Optional[datetime] = None
    last_follow_up_at: Optional[datetime] = None
    follow_up_count: Optional[int] = None
    follow_up_snoozed_until: Optional[datetime] = None

class Job(JobBase):
    id: int
    status: str
    notes: Optional[str] = None
    cover_letter: Optional[str] = None
    tailored_resume: Optional[str] = None

    @computed_field
    @property
    def resume_pdf_available(self) -> bool:
        """True when tailored_resume is LaTeX that GET /api/jobs/{id}/resume/pdf can compile."""
        t = self.tailored_resume or ""
        return "\\documentclass" in t and "\\begin{document}" in t
    cold_email: Optional[str] = None
    match_score: Optional[int] = None
    match_reason: Optional[str] = None
    external_id: Optional[str] = None
    yoe: Optional[str] = None
    score_match: Optional[str] = None
    score_north_star: Optional[str] = None
    score_comp: Optional[str] = None
    score_culture: Optional[str] = None
    score_red_flags: Optional[str] = None
    legitimacy_tier: Optional[str] = None
    fingerprint: Optional[str] = None
    # Legacy fields
    score_tech_stack: Optional[str] = None
    score_experience: Optional[str] = None
    score_domain: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    applied_at: Optional[datetime] = None
    last_follow_up_at: Optional[datetime] = None
    follow_up_count: Optional[int] = None
    follow_up_snoozed_until: Optional[datetime] = None
    alerted_at: Optional[datetime] = None

    class Config:
        from_attributes = True

class ExtensionPayload(BaseModel):
    url: str
    page_title: str
    description: Optional[str] = None
    company: Optional[str] = None
    title: Optional[str] = None

class ExtensionBatchPayload(BaseModel):
    jobs: List[ExtensionPayload]

# `resume`: a filename grounds generation in that resume; null/omitted uses the
# primary (first) uploaded resume; "" means "knowledge base only" — no resume is
# read at all and generation is grounded in the knowledge base + job description.
class GenerationRequest(BaseModel):
    resume: Optional[str] = None
    generation_mode: Optional[str] = None

# No `type` field: one generation pass always returns all three materials
# (cover_letter, cold_email, tailored_resume) because they share one LLM call.
class OnDemandRequest(BaseModel):
    company: str
    title: str
    description: str
    resume: Optional[str] = None
    generation_mode: Optional[str] = None

class SettingsBase(BaseModel):
    resume_text: Optional[str] = None
    excludes: Optional[str] = None
    location_prefs: Optional[str] = None
    onboarding_completed: Optional[bool] = False
    telegram_chat_id: Optional[str] = None
    telegram_bot_token: Optional[str] = None
    telegram_alerts_enabled: Optional[bool] = True
    healthcheck_ping_url: Optional[str] = None
    gemini_api_key: Optional[str] = None
    gemini_model: Optional[str] = "gemini-2.5-flash, gemini-flash-latest, gemini-2.5-pro"
    cron_schedule: Optional[str] = "0 */12 * * *"
    trash_retention_days: Optional[int] = 30
    active_companies: Optional[str] = None
    search_keywords: Optional[str] = None
    extracted_keywords: Optional[str] = None
    target_roles: Optional[str] = None
    base_salary_expectations: Optional[str] = None
    profile_narrative: Optional[str] = None
    debug_logging_enabled: Optional[bool] = False
    min_match_score: Optional[int] = 50
    alert_min_score: Optional[int] = 75
    max_eval_per_run: Optional[int] = 200
    total_prompt_tokens: Optional[int] = 0
    total_candidate_tokens: Optional[int] = 0
    custom_guidelines: Optional[str] = None
    model_telemetry: Optional[str] = None
    api_key_tag: Optional[str] = None
    max_pages: Optional[int] = 3
    
    ai_mode: Optional[str] = "gemini"
    openai_api_key: Optional[str] = None
    anthropic_api_key: Optional[str] = None
    grok_api_key: Optional[str] = None
    ollama_url: Optional[str] = "http://localhost:11434"
    ollama_model: Optional[str] = "llama3"
    cerebras_api_key: Optional[str] = None
    cerebras_model: Optional[str] = "llama3.1-8b"

    career_agent_cloud_token: Optional[str] = None
    career_agent_account_email: Optional[str] = None
    crowdsourcing_enabled: Optional[bool] = False
    crowdsource_delta_sync: Optional[bool] = True

class Settings(SettingsBase):
    id: int
    class Config:
        from_attributes = True

class SyncLogBase(BaseModel):
    jobs_found: int
    status: str
    error_message: Optional[str] = None
    trigger_source: str = "MANUAL"
    detailed_logs: Optional[str] = None
    raw_logs: Optional[str] = None

class SyncLog(SyncLogBase):
    id: int
    timestamp: UTCDateTime
    class Config:
        from_attributes = True

class ScraperHealthBase(BaseModel):
    provider_name: str
    status: str
    error_message: Optional[str] = None
    last_run_at: Optional[datetime] = None
    last_success_at: Optional[datetime] = None
    consecutive_failures: int = 0

class ScraperHealth(ScraperHealthBase):
    class Config:
        from_attributes = True
