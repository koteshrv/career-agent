"""No-network checks for seed-list dedupe keys and the junk filter."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from emit_seeded import flag
from seed_lists import existing_keys, ident


def test_one_board_one_key_whatever_the_url_shape():
    forms = ["https://boards-api.greenhouse.io/v1/boards/Stripe/jobs?content=true",
             "https://job-boards.greenhouse.io/stripe", "https://boards.greenhouse.io/embed/job_board?for=stripe"]
    assert {ident("greenhouse", u) for u in forms} == {"stripe"}
    assert ident("lever", "https://jobs.eu.lever.co/Acme") == ident("lever", "https://api.lever.co/v0/postings/acme")
    assert ident("workday", "https://abbott.wd5.myworkdayjobs.com/en-US/AbbottCareers/job/x") == "abbott|wd5|abbottcareers"
    assert ident("bamboohr", "https://www.bamboohr.com/careers") is None  # reserved subdomain
    assert ("ashby", "acme") in existing_keys([{"company": "Acme", "url": "https://jobs.ashbyhq.com/Acme"}])


def test_junk_flags():
    def b(name, jobs=10, top="", n=1, slug="x"):
        return {"ats": "lever", "key": name, "name": name, "slug": slug, "jobs": jobs, "top_title": top, "top_n": n}
    live = [b("Acme Staffing Group"), b("Demo Corp"), b("Truckers", 50, "driver", 40), b("Fine Co", 40, "staff engineer", 2),
            b("Tiny", 1, "test"), b("Placeholder", 1, "job title")]
    live += [b(f"Copy{i}", 6, "senior widget polisher wanted for our team", 2) for i in range(5)]
    live += [b(f"Common{i}", 6, "customer success manager", 2) for i in range(6)]  # common role names are not templates
    got = {k[1]: v for k, v in flag(live).items()}
    assert got["Acme Staffing Group"] == "staffing" and got["Demo Corp"] == "test_demo"
    assert got["Truckers"] == "mono_title" and got["Tiny"] == "placeholder" and got["Placeholder"] == "placeholder"
    assert got["Copy0"] == "template" and "Fine Co" not in got
