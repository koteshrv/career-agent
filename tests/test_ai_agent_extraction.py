import json
from backend.services.ai_agent import extract_job_metadata

def test_extract_job_metadata_mocked(monkeypatch):
    sample_jd = """
    Stripe is looking for a Senior Software Engineer with 5+ years of experience to join our Core Payments team.
    Tech stack: Go, Java, Ruby, Kubernetes, AWS, Kafka, and PostgreSQL.
    You will architect high-scale microservices, design low-latency payment rails, and drive reliability.
    This role is Remote in the US or Canada.
    Salary range: $170,000 - $220,000 USD base.
    """

    # Mock _generate response from LLM
    mock_ai_response = json.dumps({
        "yoe_min": 5,
        "yoe_max": None,
        "seniority": "senior",
        "tech_stack": ["Go", "Java", "Ruby", "Kubernetes", "AWS", "Kafka", "PostgreSQL"],
        "required_skills": ["Microservices", "High Scale", "Distributed Systems"],
        "remote_policy": "remote",
        "location_restrictions": ["US", "Canada"],
        "clearance_required": False,
        "visa_sponsorship": True,
        "salary_min": 170000,
        "salary_max": 220000,
        "currency": "USD"
    })

    from backend.services import ai_agent
    monkeypatch.setattr(ai_agent, "_generate", lambda *args, **kwargs: mock_ai_response)

    meta = extract_job_metadata(sample_jd, "Senior Software Engineer", "Stripe")
    assert meta["seniority"] == "senior"
    assert meta["yoe_min"] == 5
    assert meta["remote_policy"] == "remote"
    assert "Go" in meta["tech_stack"]
    assert "PostgreSQL" in meta["tech_stack"]
    assert meta["salary_min"] == 170000.0
    assert meta["salary_max"] == 220000.0
    assert meta["currency"] == "USD"
    assert meta["clearance_required"] is False

