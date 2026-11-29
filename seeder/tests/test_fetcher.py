"""
fetch_jd_two_tier contract checks. No network, no browser, no node:
    python tests/test_fetcher.py        (also collected by pytest)
"""
import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fetcher import jd_fetcher as jf

JD = "Responsibilities: build things. " * 40
SHORT_JD = "Requirements: Python. " * 20


def fake_assess(text, title="", company=""):
    if "no longer available" in text:
        return {"ok": False, "reason": "closed_posting", "closed": True, "chars": len(text)}
    if "Loading" in text:
        return {"ok": False, "reason": "loading_shell", "closed": False, "chars": len(text)}
    return {"ok": True, "reason": None, "closed": False, "chars": len(text)}


def run(detail=None, http=(None, "uncertain"), pw=(None, "uncertain"), **kw):
    """Runs fetch_jd_two_tier with stubbed tiers and a throwaway rules file; returns (result, calls)."""
    calls = []

    async def fake_detail(url, company=None, title="", ats_provider=None, **kw):
        calls.append("detail")
        return detail

    async def fake_http(url, timeout=15.0, **kw):
        calls.append("http")
        return http

    async def fake_pw(url, timeout=40.0, **kw):
        calls.append("pw")
        return pw

    saved = {k: getattr(jf, k) for k in ("fetch_jd_detail", "fetch_jd_http", "fetch_jd_playwright",
                                         "_quality_assess", "_RULES_FILE", "_playwright_semaphore")}
    if not kw.pop("keep_tally", False):
        jf._pw_tally.clear()
    jf.fetch_jd_detail, jf.fetch_jd_http, jf.fetch_jd_playwright = fake_detail, fake_http, fake_pw
    jf._quality_assess = fake_assess
    jf._playwright_semaphore = None  # bind a fresh semaphore to this asyncio.run loop
    if saved["_RULES_FILE"] is jf._RULES_FILE and not kw.pop("keep_rules", False):
        jf._RULES_FILE = Path(tempfile.mkdtemp()) / "rules.json"
        jf._failed_http_companies.clear()
        jf._failed_http_domains.clear()
    try:
        url = kw.pop("url", "https://careers.acme.example/jobs/1")
        return asyncio.run(jf.fetch_jd_two_tier(url, **kw)), calls
    finally:
        for k, v in saved.items():
            setattr(jf, k, v)


def test_detail_first_and_short_circuits():
    res, calls = run(detail={"text": JD, "via": "x"}, http=("other", "active"), company="Acme")
    assert res == (JD, "active") and calls == ["detail"]


def test_detail_closed_is_expired():
    assert run(detail={"text": "", "closed": True})[0] == (None, "expired")


def test_detail_junk_falls_through_to_http():
    res, calls = run(detail={"text": "Loading..."}, http=(JD, "active"), company="Acme")
    assert res == (JD, "active") and calls == ["detail", "http"]


def test_detail_final_without_jd_skips_page_tiers():
    # The platform's own record has no JD (Kotak's title-only Oracle requisitions):
    # the page renders the same nothing, so neither HTTP nor Playwright runs.
    res, calls = run(detail={"text": "", "final": True, "via": "oraclecloud"}, http=(JD, "active"), pw=(JD, "active"))
    assert res == (None, "bad:source_empty") and calls == ["detail"]
    res, calls = run(detail={"text": "Loading...", "final": True}, http=(JD, "active"))
    assert res == (None, "bad:loading_shell") and calls == ["detail"]


def test_http_pass_skips_playwright():
    res, calls = run(http=(SHORT_JD, "active"), pw=(JD, "active"), company="Acme")
    assert res == (SHORT_JD, "active") and calls == ["detail", "http"]


def test_http_junk_probes_playwright_and_marks_company():
    res, calls = run(http=("Skip to main content Loading...", "active"), pw=(JD, "active"), company="Acme")
    assert res == (JD, "active") and calls == ["detail", "http", "pw"]
    assert "acme" in jf._failed_http_companies and jf._failed_http_domains == {}
    jf._failed_http_companies.clear()
    # Both fail: no rule.
    run(http=("Loading...", "active"), pw=("Loading", "active"), company="Acme")
    assert jf._failed_http_companies == {}


def test_rule_routes_to_playwright_then_expires():
    jf._RULES_FILE, saved = Path(tempfile.mkdtemp()) / "rules.json", jf._RULES_FILE
    try:
        jf._failed_http_companies.clear()
        jf.mark_http_failed("Acme", "careers.acme.example")
        assert jf.is_http_failed("Acme")
        res, calls = run(http=(JD, "active"), pw=(JD, "active"), company="Acme", keep_rules=True)
        assert calls == ["detail", "pw"]
        jf._failed_http_companies["acme"] = time.time() - jf.RULE_TTL - 1
        assert not jf.is_http_failed("Acme")
    finally:
        jf._RULES_FILE = saved
        jf._failed_http_companies.clear()


def test_junk_never_active():
    res, _ = run(http=("Loading...", "active"), pw=("Loading complete", "active"), company="Acme")
    assert res == (None, "bad:loading_shell")
    res, _ = run(http=("Loading...", "active"), allow_playwright=False, company="Acme")
    assert res == (None, "bad:loading_shell")


def test_longest_passing_never_shorter():
    # HTTP fails, Playwright passes: Playwright's text is returned (not HTTP's junk, even if longer).
    junk = "Loading " * 1000
    res, _ = run(http=(junk, "active"), pw=(SHORT_JD, "active"), company="Acme")
    assert res == (SHORT_JD, "active")


def test_closed_is_expired():
    res, calls = run(http=("This job is no longer available", "active"), pw=(JD, "active"))
    assert res == (None, "expired") and "pw" not in calls
    assert run(http=(None, "expired"))[0] == (None, "expired")
    assert run(http=("Loading", "active"), pw=(None, "expired"))[0] == (None, "expired")


def test_blocked_and_uncertain():
    assert run(http=(None, "blocked"), pw=(None, "blocked"))[0] == (None, "blocked")
    # A later network failure does not hide an earlier informative result.
    assert run(http=("Loading", "active"), pw=(None, "uncertain"))[0] == (None, "bad:loading_shell")
    assert run()[0] == (None, "uncertain")


def test_shared_hosts_never_marked():
    jf._RULES_FILE, saved = Path(tempfile.mkdtemp()) / "rules.json", jf._RULES_FILE
    try:
        for host in ("jobs.lever.co", "boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.smartrecruiters.com",
                     "apply.workable.com", "jobs.ashbyhq.com", "acme.wd5.myworkdayjobs.com", "acme.darwinbox.in",
                     "eeho.fa.us2.oraclecloud.com"):
            jf.mark_http_failed(None, host)
            assert not jf.is_http_failed(None, host), host
        assert jf._failed_http_domains == {}
        # Company given: keyed by company, the (shared) domain untouched.
        jf.mark_http_failed("Spotify", "jobs.lever.co")
        assert jf.is_http_failed("Spotify") and not jf.is_http_failed("Other Co", "jobs.lever.co")
        assert not jf.is_http_failed(None, "jobs.lever.co")
        # Single-company host with no company known: domain key.
        jf.mark_http_failed(None, "careers.acme.example")
        assert jf.is_http_failed(None, "careers.acme.example")
    finally:
        jf._RULES_FILE = saved
        jf._failed_http_companies.clear()
        jf._failed_http_domains.clear()


def test_rules_file_cleaned_on_load():
    path = Path(tempfile.mkdtemp()) / "rules.json"
    now = time.time()
    path.write_text(json.dumps({
        "companies": {"fresh co": now - 60, "old co": now - jf.RULE_TTL - 60, "bad": "x"},
        "domains": {"jobs.lever.co": now, "careers.acme.example": now - 60},
    }))
    jf._RULES_FILE, saved = path, jf._RULES_FILE
    try:
        jf._load_scraping_rules()
        assert set(jf._failed_http_companies) == {"fresh co"}
        assert set(jf._failed_http_domains) == {"careers.acme.example"}
        on_disk = json.loads(path.read_text())
        assert set(on_disk["companies"]) == {"fresh co"} and "jobs.lever.co" not in on_disk["domains"]
        # Legacy list format (no timestamps) is dropped entirely.
        path.write_text(json.dumps({"companies": ["amazon"], "domains": ["jobs.lever.co"]}))
        jf._load_scraping_rules()
        assert jf._failed_http_companies == {} and jf._failed_http_domains == {}
    finally:
        jf._RULES_FILE = saved
        jf._failed_http_companies.clear()
        jf._failed_http_domains.clear()


def test_detail_spawn_gate():
    rules = [{"id": "greenhouse", "hosts": ["greenhouse.io", "databricks.com"]}, {"id": "amazon", "hosts": ["amazon.jobs"]}]
    assert jf._detail_matches(rules, "www.amazon.jobs", None)
    assert jf._detail_matches(rules, "job-boards.greenhouse.io", None)
    assert jf._detail_matches(rules, "careers.acme.example", "greenhouse")
    assert not jf._detail_matches(rules, "careers.acme.example", "workday")
    assert not jf._detail_matches(rules, "notamazon.jobs.example", None)


def test_extract_text_unescapes_and_keeps_lists():
    page = ('<html><head><script type="application/ld+json">' + json.dumps({
        "@context": "https://schema.org", "@type": "JobPosting",
        "description": "&lt;p&gt;About &amp;amp; us&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;li&gt;SQL&lt;/li&gt;&lt;/ul&gt;"
                       + "&lt;p&gt;" + "x " * 300 + "&lt;/p&gt;"}) + '</script></head><body></body></html>')
    text = jf.extract_text_from_html(page)
    assert "<" not in text and "&lt;" not in text and "&amp;" not in text
    assert "About & us\n- Python\n- SQL\n" in text
    page = ('<html><body><nav>Home Teams Locations My profile Sign out</nav>'
            '<div id="job-detail"><h1>Engineer</h1><div class="section">' + "Build systems. " * 30
            + '</div><div class="section"><h2>Basic Qualifications</h2><ul><li>3+ years</li><li>Go</li></ul></div></div>'
            '<footer>Privacy</footer></body></html>')
    text = jf.extract_text_from_html(page)
    assert "My profile" not in text and "Privacy" not in text
    assert "### Basic Qualifications\n- 3+ years\n- Go" in text


def test_redirect_away_is_bad_not_active():
    assert jf.redirected_away("https://careers.epam.com/en/vacancy/dev-blt9q_en", "https://careers.epam.com/en/jobs")
    assert jf.redirected_away("https://acme.example/careers/job?gh_jid=12345", "https://acme.example/careers")
    assert not jf.redirected_away("http://acme.example/jobs/123", "https://www.acme.example/en/jobs/123/")
    assert not jf.redirected_away("https://acme.example/careers/job?gh_jid=12345", "https://boards.greenhouse.io/acme/jobs/12345")
    assert jf._browser_result({"text": JD, "finalUrl": "https://careers.epam.com/en/jobs"},
                              "https://careers.epam.com/en/vacancy/dev-blt9q_en") == (None, "redirected")
    # A redirect off the posting is a closure, not a retryable failure: it used to
    # come back "bad:redirected" and burn every fetch attempt on a dead posting.
    res, calls = run(http=(None, "redirected"), pw=(JD, "active"))
    assert res == (None, "expired") and "pw" not in calls
    res, calls = run(detail={"text": "", "closed": False}, http=(None, "redirected"))
    assert res == (None, "expired")


def test_bot_wall_detection():
    assert jf._is_bot_wall("Just a moment... Checking your browser")
    assert jf._is_bot_wall("Request unsuccessful. Incapsula incident ID: 123")
    assert not jf._is_bot_wall("Security Engineer. Investigate access denied events. " * 100)
    assert jf._browser_result({"text": "Access Denied. Reference #18.abc", "statusCode": 403}) == (None, "blocked:403")
    assert jf._browser_result({"text": "", "statusCode": 404}) == (None, "expired")
    assert jf._browser_result({"text": JD, "statusCode": 200}) == (JD.strip(), "active")


def test_retry_after_is_parsed_and_clamped():
    from email.utils import format_datetime
    from datetime import datetime, timedelta, timezone
    assert jf.parse_retry_after("3") == 3.0
    assert jf.parse_retry_after(" 7 ") == 7.0
    assert jf.parse_retry_after("86400") == jf.MAX_RETRY_AFTER  # hostile value clamped
    assert jf.parse_retry_after("-5") == 0.0
    assert jf.parse_retry_after(None) == jf.DEFAULT_RETRY_AFTER
    assert jf.parse_retry_after("soon") == jf.DEFAULT_RETRY_AFTER
    soon = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=20))
    assert 15 <= jf.parse_retry_after(soon) <= 21
    assert jf.parse_retry_after(format_datetime(datetime(2000, 1, 1, tzinfo=timezone.utc))) == 0.0
    assert jf.throttled_seconds("throttled:9") == 9.0
    assert jf.throttled_seconds("throttled:bad") == jf.DEFAULT_RETRY_AFTER
    assert jf.throttled_seconds("uncertain") is None
    assert jf.throttled_seconds(None) is None


def test_429_is_throttled_not_uncertain_and_never_escalates():
    class FakeResp:
        def __init__(self, code, headers=None):
            self.status_code, self.headers, self.text, self.history = code, headers or {}, "Too Many Requests", []
            self.url = "https://jobs.acme.example/1"

    class FakeClient:
        def __init__(self, resp): self.resp = resp
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url): return self.resp

    def http(code, headers=None):
        import httpx
        real = httpx.AsyncClient
        httpx.AsyncClient = lambda **kw: FakeClient(FakeResp(code, headers))
        try:
            return asyncio.run(jf.fetch_jd_http("https://jobs.acme.example/1"))
        finally:
            httpx.AsyncClient = real

    assert http(429, {"Retry-After": "12"}) == (None, "throttled:12")
    assert http(503) == (None, f"throttled:{jf.DEFAULT_RETRY_AFTER:g}")
    assert http(500) == (None, "uncertain:http_500")  # a plain 5xx stays retryable, with its status
    assert jf._browser_result({"text": "", "statusCode": 429}) == (None, f"throttled:{jf.DEFAULT_RETRY_AFTER:g}")

    # A throttling host must not then be hit with a full browser render.
    res, calls = run(http=(None, "throttled:12"), pw=(JD, "active"))
    assert res == (None, "throttled:12") and "pw" not in calls


# --- failure classification -------------------------------------------------

def _http_with(resp=None, exc=None):
    """fetch_jd_http against a fake httpx client that returns `resp` or raises `exc`."""
    import httpx

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url):
            if exc:
                raise exc
            return resp

    real = httpx.AsyncClient
    httpx.AsyncClient = lambda **kw: FakeClient()
    try:
        return asyncio.run(jf.fetch_jd_http("https://jobs.acme.example/1"))
    finally:
        httpx.AsyncClient = real


class _Resp:
    def __init__(self, code, text="", headers=None):
        self.status_code, self.text, self.headers, self.history = code, text, headers or {}, []
        self.url = "https://jobs.acme.example/1"


def test_failures_carry_their_reason():
    import httpx
    assert _http_with(exc=httpx.ReadTimeout("slow")) == (None, "uncertain:timeout")
    assert _http_with(exc=httpx.ConnectError("refused")) == (None, "uncertain:network")
    assert _http_with(_Resp(403, "Forbidden")) == (None, "blocked:403")
    assert _http_with(_Resp(401)) == (None, "blocked:401")
    assert _http_with(_Resp(200, "<title>Just a moment...</title>Checking your browser")) == (None, "blocked:waf")
    assert _http_with(_Resp(502)) == (None, "uncertain:http_502")
    assert jf._browser_result({"text": "", "error": "page.goto: Timeout 40000ms exceeded."}) == (None, "uncertain:timeout")
    assert jf._browser_result({"text": "", "error": "net::ERR_CONNECTION_CLOSED"}) == (None, "uncertain:browser")
    assert jf.failure_kind("blocked:403") == "blocked" and jf.failure_kind("uncertain") == "uncertain"
    assert jf.failure_kind(None) == "uncertain"
    # The orchestrator keeps the reason instead of flattening it to "uncertain".
    assert run(http=(None, "uncertain:timeout"), pw=(None, "uncertain:browser"))[0] == (None, "uncertain:timeout")
    assert run(http=(None, "blocked:403"), pw=(None, "uncertain:timeout"))[0] == (None, "blocked:403")
    assert run(http=(None, "uncertain:timeout"), pw=("Loading", "active"))[0] == (None, "bad:loading_shell")


# --- clean_jd_text (fixtures shaped like real final_seeder.db rows) ----------

_BYTEDANCE = (
    "推荐算法工程师-抖音 北京 正式 研发 - 算法 职位 ID：A00000A 职位描述 "
    "1、负责抖音的业务推荐算法工作，共同搭建行业顶尖的推荐系统，为用户提供一流的产品体验； "
    "2、将机器学习技术应用到抖音的场景业务，优化用户体验促进业务发展； "
    "3、研究方向包含且不局限于：深度学习、图神经网络、多任务学习、模型压缩和加速、多模态技术等； "
    "职位要求 1、本科及以上学历，计算机相关专业，具有3年以上推荐系统经验； "
    "2、熟悉常用机器学习算法，具备扎实的编程能力； 3、有良好的沟通能力和团队合作精神。 投递"
)
_BYTEDANCE_RELATED = (
    " 相关职位 搜索评测产品经理-TikTok 北京 产品 - 产品经理 社招 职位 ID：A111111 "
    "风控策略产品经理（处置优化方向）-TikTok 北京 产品 - 产品经理 社招 职位 ID：A222222 "
    "高级策略产品经理（大模型应用）-TikTok 北京 产品 - 产品经理 社招 职位 ID：A333333"
)
_ACCENTURE = (
    "Job Description Project Role : Custom Software Engineer Project Role Description : Develop custom software "
    "solutions to design, code, and enhance components across systems or applications. Must have skills : Spring Boot. "
    "Summary: As a Custom Software Engineer, you will analyze, design, code, and test multiple components of "
    "application code. Roles & Responsibilities: - Expected to perform independently. - Participate in team "
    "discussions. - Contribute in providing solutions to work related problems. Professional & Technical Skills: "
    "- Must To Have Skills: Proficiency in Spring Boot. - Strong understanding of microservices architecture. "
    "Additional Information: - The candidate should have minimum 3 years of experience in Spring Boot. "
    "- A 15 years full time education is required. About Accenture Important Notice"
)
_ACCENTURE_RELATED = (
    " Similar jobs Custom Software Engineer Bengaluru | Full time | Experience: 3-5 years "
    "Application Developer Hyderabad | Full time | Experience: 5-8 years Inbound Sales Representative Pune"
)


def test_clean_jd_text_cuts_other_postings_off_the_end():
    assert jf.clean_jd_text(_BYTEDANCE + _BYTEDANCE_RELATED) == _BYTEDANCE
    assert jf.clean_jd_text(_ACCENTURE + _ACCENTURE_RELATED) == _ACCENTURE
    # Prose, not a heading: left alone.
    prose = _ACCENTURE + " Candidates with experience in similar jobs at large firms are welcome."
    assert jf.clean_jd_text(prose) == prose
    # A marker in the first 40% is not a trailing block; nothing is cut.
    early = "Similar jobs " + _ACCENTURE
    assert jf.clean_jd_text(early) == early
    # The head alone must still be a JD, or the text stays whole.
    thin = "Apply now. " * 3 + "Similar jobs Engineer Pune"
    assert jf.clean_jd_text(thin) == thin
    assert jf.clean_jd_text("") == "" and jf.clean_jd_text(None) is None


def test_clean_jd_text_decodes_escaped_inline_markup():
    # Greenhouse boards-api `content`, as stored for 6k Databricks/Stripe/... rows.
    gh = ("&lt;h2&gt;&lt;strong&gt;About the role&lt;/strong&gt;&lt;/h2&gt;&lt;p&gt;You will build data "
          "pipelines &amp;amp; services.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;3+ years of Python&lt;/li&gt;"
          "&lt;li&gt;Experience with Spark&lt;/li&gt;&lt;/ul&gt;")
    out = jf.clean_jd_text(gh)
    assert "&lt;" not in out and "<" not in out and "&amp;" not in out
    assert "### About the role\nYou will build data pipelines & services.\n- 3+ years of Python\n- Experience with Spark" == out
    # Plain text with stray entities (22.8k accepted rows: "Job Description &amp; Summary").
    assert jf.clean_jd_text("Job Description &amp; Summary &#39;x&#39;") == "Job Description & Summary 'x'"
    plain = "C++ & Go; salary > 10 LPA"
    assert jf.clean_jd_text(plain) == plain


_CHROME = json.loads((Path(__file__).parent / "fixtures" / "jd-page-chrome.json").read_text(encoding="utf-8"))


def _clean(name):
    s = _CHROME[name]
    return s["text"], jf.clean_jd_text(s["text"], s["title"], s["company"])


def test_clean_jd_text_strips_leading_and_trailing_page_chrome():
    raw, out = _clean("accenture")  # nav bar + "Discover where this job fits" footer
    assert raw.startswith("Careers Job Search Saved Jobs") and out.startswith("IMU CAL Manager")
    assert "Discover where this job fits" not in out and "Interview tips" not in out
    raw, out = _clean("successfactors")  # search bar + job-alert widget
    assert "receive an alert" not in out and out.startswith("ABL - Developer")
    raw, out = _clean("sap_alert_tail")  # alert widget at the end
    assert raw.endswith("Create Alert") and "receive an alert" not in out
    raw, out = _clean("hcl_page_dump")  # <title> + cookie banner + skip link; footer + consent manager
    assert "We use cookies" not in out[:300] and "Cookie Consent Manager" not in out
    assert out.endswith("totaled $14.8\xa0billion.")
    for name in ("accenture", "successfactors", "sap_alert_tail", "hcl_page_dump"):
        assert jf._assess(_clean(name)[1])["ok"], name


def test_clean_jd_text_keeps_chrome_when_the_rest_is_no_jd():
    # A page that fails (here banner_only: a company blurb plus the "leaving this site"
    # notice) is never trimmed into one that passes.
    raw, out = _clean("nagarro_leaving_site")
    assert not jf._assess(raw)["ok"] and out == raw
    # A lead block with JD signals in it is not chrome; a tail cut must leave a JD.
    jd = "Responsibilities: you will design and maintain billing systems. Requirements: 5+ years of Python. " * 4
    lead = "Responsibilities: you will lead the team. Requirements: 5+ years. Skip to main content " + jd
    assert jf.clean_jd_text(lead) == lead
    thin = "Engineer Pune Apply now. " * 6 + "Cookie Consent Manager When you visit any website"
    assert jf.clean_jd_text(thin) == thin
    assert jf.clean_jd_text("Skip to main content " + jd) == jd


def test_clean_jd_text_drops_broken_word_markup():
    raw, out = _clean("tcs_word_markup")
    assert "mso-" in raw and "mso-" not in out and 'style="' not in out
    assert "b. Connectivity and latency concerns" in out
    t = ('Knowledge of Snowflake. · < span style="font-family:"Calibri",sans-serif; mso-fareast-font-family:Calibri">'
         'Exposure to Python. p listparagraphcxsplast="" style="text-indent:-18.0pt;mso-list:l3 level1 lfo4; '
         'tab-stops:list 36.0pt">Network issues /p and latency, and/or p&l')
    assert jf.clean_jd_text(t) == "Knowledge of Snowflake. · Exposure to Python. Network issues and latency, and/or p&l"
    prose = 'Use a style="x" attribute? No: write "p style" in prose and a/b tests.'
    assert jf.clean_jd_text(prose) == prose


def test_two_tier_stores_the_cleaned_text():
    res, _ = run(http=(_ACCENTURE + _ACCENTURE_RELATED, "active"))
    assert res == (_ACCENTURE, "active")


# --- per-domain Playwright give-up -------------------------------------------

def test_playwright_gives_up_on_a_domain_that_never_passes():
    saved = jf.PLAYWRIGHT_GIVE_UP
    jf.PLAYWRIGHT_GIVE_UP = 3
    try:
        jf._pw_tally.clear()
        for _ in range(3):
            res, calls = run(http=("Loading", "active"), pw=(None, "uncertain:timeout"), keep_tally=True)
            assert "pw" in calls
        res, calls = run(http=("Loading", "active"), pw=(JD, "active"), keep_tally=True)
        assert calls == ["detail", "http"] and res == (None, "bad:loading_shell")
        res, calls = run(pw=(JD, "active"), keep_tally=True)
        assert res == (None, "uncertain:pw_given_up")
        # Another domain is unaffected, and one pass keeps a domain rendering.
        res, calls = run(pw=(JD, "active"), url="https://other.example/jobs/1", keep_tally=True)
        assert res == (JD, "active")
        jf._pw_tally.clear()
        run(http=("Loading", "active"), pw=(JD, "active"), keep_tally=True)
        for _ in range(4):
            res, calls = run(http=("Loading", "active"), pw=(None, "uncertain:timeout"), keep_tally=True)
            assert "pw" in calls
        # A closure counts as a real answer.
        jf._pw_tally.clear()
        run(http=("Loading", "active"), pw=(None, "expired"), keep_tally=True)
        assert not jf.playwright_given_up("careers.acme.example") and jf._pw_tally["careers.acme.example"] == [1, 1]
    finally:
        jf.PLAYWRIGHT_GIVE_UP = saved
        jf._pw_tally.clear()


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)


def test_http_405_retries_with_plain_user_agent(monkeypatch):
    """iCIMS answers 405 to a browser-like UA; the retry with a plain UA must be used."""
    import httpx
    seen = []

    def handler(req):
        seen.append(req.headers["user-agent"])
        if "Mozilla" in req.headers["user-agent"]:
            return httpx.Response(405, text="nope")
        return httpx.Response(200, text="<html><body><main>" + JD + "</main></body></html>")

    real = httpx.AsyncClient
    monkeypatch.setattr(jf.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    text, status = asyncio.run(jf.fetch_jd_http("https://x.icims.com/jobs/1/job"))
    assert status == "active" and len(seen) == 2


def test_http_503_icims_retries_once(monkeypatch):
    import httpx
    calls = []

    def handler(req):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(503, text="busy")
        return httpx.Response(200, text="<html><body><main>" + JD + "</main></body></html>")

    async def no_sleep(_):
        pass

    real = httpx.AsyncClient
    monkeypatch.setattr(jf.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(jf.asyncio, "sleep", no_sleep)
    text, status = asyncio.run(jf.fetch_jd_http("https://x.icims.com/jobs/1/job"))
    assert status == "active" and len(calls) == 2


def test_http_202_is_never_a_description(monkeypatch):
    import httpx
    real = httpx.AsyncClient
    monkeypatch.setattr(jf.httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(lambda r: httpx.Response(202, text=JD)), **kw))
    text, status = asyncio.run(jf.fetch_jd_http("https://careers.ibm.com/careers/JobDetail?jobId=1"))
    assert text is None and status == "uncertain:http_202"


def test_browser_202_is_retry_later_not_stored():
    text, status = jf._browser_result({"text": JD, "statusCode": 202})
    assert text is None and status.startswith("throttled:")
