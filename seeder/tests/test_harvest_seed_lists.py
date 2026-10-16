"""No-network tests for the seed-list harvester's parser and writer."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from harvest_seed_lists import append_candidates, extract_candidates, load_existing

README_SNIPPET = """
# Companies
- [Acme](https://boards.greenhouse.io/acmecorp) - Somewhere
- [Embedded](https://boards.greenhouse.io/embed/job_board?for=embedtoken&b=https%3A%2F%2Fx.com)
- [JobBoards](https://job-boards.greenhouse.io/NewStyle/jobs/4012345?gh_jid=4012345)
- [Vanity](https://vanityco.greenhouse.io/)
- [Lever](https://jobs.lever.co/LeverCo/abc-123?lever-origin=applied)
- [LeverEU](https://jobs.eu.lever.co/eucorp)
- [Ashby](https://jobs.ashbyhq.com/Sardine.ai/some-job)
- [Workable](https://apply.workable.com/wk-corp/j/ABCD1234/)
- [WorkableShort](https://apply.workable.com/j/XYZ99)
- [Smart](https://jobs.smartrecruiters.com/MyCompany/123-role)
- [SmartCareers](https://careers.smartrecruiters.com/OtherCo)
- [NotATS](https://example.com/careers)
- [Boards root](https://boards.greenhouse.io/)
"""

LISTINGS_SNIPPET = json.dumps([
    {"company_name": "Foo", "url": "https://boards.greenhouse.io/foolabs/jobs/1?gh_jid=1&utm_source=Simplify"},
    {"company_name": "Bar", "url": "https://jobs.lever.co/barinc/uuid?utm_source=Simplify"},
    {"company_name": "Baz", "url": "https://jobs.ashbyhq.com/bazhq/uuid/application"},
    {"company_name": "Qux", "url": "https://apply.workable.com/quxio/j/AAAA/"},
    {"company_name": "Nope", "url": "https://nope.example.com/apply"},
])


def pairs(cands):
    return {(p, s) for p, s, _ in cands}


def test_readme_extraction():
    got = pairs(extract_candidates(README_SNIPPET))
    assert got == {
        ("greenhouse", "acmecorp"),
        ("greenhouse", "embedtoken"),
        ("greenhouse", "newstyle"),
        ("greenhouse", "vanityco"),
        ("lever", "leverco"),
        ("lever", "eucorp"),
        ("ashby", "Sardine.ai"),
        ("workable", "wk-corp"),
        ("smartrecruiters", "MyCompany"),
        ("smartrecruiters", "OtherCo"),
    }


def test_listings_json_extraction():
    got = pairs(extract_candidates(LISTINGS_SNIPPET))
    assert got == {
        ("greenhouse", "foolabs"),
        ("lever", "barinc"),
        ("ashby", "bazhq"),
        ("workable", "quxio"),
    }


def test_append_dedupes_and_contract(tmp_path):
    cands = {("lever", "acme", "https://jobs.lever.co/acme"),
             ("greenhouse", "acme", "https://boards.greenhouse.io/acme")}
    written = append_candidates(cands, tmp_path, load_existing(tmp_path))
    assert written == {"lever": 1, "greenhouse": 1}
    # second run: everything already present
    written = append_candidates(cands, tmp_path, load_existing(tmp_path))
    assert written == {}
    line = json.loads((tmp_path / "candidates-lever.jsonl").read_text())
    assert line == {"platform": "lever", "slug": "acme",
                    "source": "seedlist", "url": "https://jobs.lever.co/acme"}
