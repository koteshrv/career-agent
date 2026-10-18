"""Excludes match whole words/phrases (case-insensitive), never raw substrings:
"intern" once ignored "International", "Internal" and "Internet" postings."""
import json
import subprocess

from backend.services.common import check_jd_content, check_keywords_and_location, node_excludes

KW, LOCS = ["engineer", "manager"], []


def test_title_exclude_is_whole_word():
    neg = ["intern"]
    for ok in ("International Payments Engineer", "Internal Tools Engineer", "Internet Platform Engineer"):
        assert check_keywords_and_location(ok, "", KW, LOCS, neg), ok
    for bad in ("Engineering Intern", "Software Engineer INTERN", "Intern - Backend Engineer"):
        assert not check_keywords_and_location(bad, "", KW, LOCS, neg), bad


def test_short_and_symbol_terms_and_phrases():
    assert not check_keywords_and_location("SAP Engineer", "", KW, LOCS, ["sap"])
    assert check_keywords_and_location("Sapient Engineer", "", KW, LOCS, ["sap"])
    assert not check_keywords_and_location("C++ Engineer", "", KW, LOCS, ["c++"])
    assert check_keywords_and_location("C Engineer", "", KW, LOCS, ["c++"])
    assert not check_keywords_and_location("Senior Sales  Manager", "", KW, LOCS, ["sales manager"])
    assert check_keywords_and_location("Salesforce Manager", "", KW, LOCS, ["sales manager"])


def test_jd_exclude_returns_matched_term():
    jd = "Join our international team building internal and internet-scale systems."
    assert check_jd_content(jd, ["intern"]) == (True, None)
    assert check_jd_content("This is a 6-month Intern role.", ["Intern"]) == (False, "Intern")
    assert check_jd_content("You will build iOS apps.", ["word:iOS"]) == (False, "iOS")


def test_node_filters_get_the_same_rule():
    assert node_excludes(["intern", " ", "stem:crypto", "word:vp"]) == ["word:intern", "stem:crypto", "word:vp"]
    script = (
        "import { buildTitleFilter, buildContentFilter } from './sources/title-keywords.mjs';"
        "const f = buildTitleFilter({ negative: JSON.parse(process.argv[1]) });"
        "const c = buildContentFilter({ negative: JSON.parse(process.argv[1]) });"
        "console.log(JSON.stringify([f('International Engineer'), f('Engineering Intern'),"
        " c('an international team'), c('a summer intern role')]));"
    )
    out = subprocess.run(["node", "--input-type=module", "-e", script, json.dumps(node_excludes(["intern"]))],
                         capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [True, False, True, False]


def test_bulk_evaluate_stores_excluded_term(db_session, monkeypatch):
    from unittest.mock import patch
    from backend.database import crud, models, schemas
    from backend.services import api_engine

    crud.update_settings(db_session, schemas.SettingsBase(excludes=json.dumps(["intern"]), gemini_api_key="k"))
    db_session.add(models.Job(company="Acme", title="Engineer", url="https://acme.example/1",
                              description="Summer Intern program. " * 20))
    db_session.commit()
    processed = {"https://acme.example/1": {"text": "Summer Intern program. " * 20, "fingerprint": "",
                                            "liveness": "content_rejected", "content_passed": False}}

    async def fake_process(items, content_filter=None):
        assert content_filter == {"negative": ["word:intern"]}
        return processed

    with patch.object(api_engine.agent, "extract_resume_text", return_value="resume"), \
         patch.object(api_engine, "process_jobs", fake_process), \
         patch.object(api_engine.agent, "batch_evaluate_jobs", return_value=[]), \
         patch.object(api_engine.notifications, "notify_matches"):
        api_engine.bulk_evaluate_jobs(db_session, [{"url": "https://acme.example/1"}])
    job = db_session.query(models.Job).one()
    assert (job.status, job.match_reason) == ("IGNORED", "Excluded: intern")
