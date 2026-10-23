"""Explainable, deterministic quality flags for a job row (pure; no I/O).

job_flags(row, now=None) -> {
    "staffing": bool, "scam_risk": bool, "test_or_junk": bool, "evergreen_risk": bool,
    "apply_process": "simple" | "account_required" | "unknown",
    "reasons": {"staffing": [..], "scam_risk": [..], ...},   # only flags that fired
    "dup_count": int,  # identical postings seen (for UI dedup)
    "hidden": bool,   # any of the four risk flags -> hide by default ("show hidden" reveals)
}

Row keys used: company, title, location, url, provider, text, date_posted, listing.postedAt,
optional dup_count + dup_span_days (rows sharing dup_key(); span = max-min row_date in days).

apply_process mapping (heuristic; URL host wins over provider because aggregators such as
getro/phenom/radancy re-host other ATSes):
  simple            public form, no sign-up needed: greenhouse, lever, ashby, smartrecruiters,
                    workable, recruitee, breezy, bamboohr, jazzhr, teamtailor, pinpoint, personio,
                    join, comeet, rippling, gem, dover, freshteam, zohorecruit, jobvite, keka,
                    jobsoid, recruiterflow, turbohire, kula, trakstar, paylocity, hirewand,
                    pyjamahr, talentrecruit
  account_required  candidate account / login / OTP profile first: workday, successfactors(+classic),
                    taleo, oraclecloud, icims, peoplestrong, eightfold, avature, csod, ultipro,
                    adp-workforcenow, darwinbox, zwayam, ripplehire, sensehq, mynexthire, workline,
                    and big-company own portals (tcs, infosys, accenture, capgemini, cognizant,
                    ibm, jio, tech-mahindra, kpit, epam, globallogic, ...)
  unknown           everything else (phenom, radancy, jibeapply, custom portals, aggregators)
"""
import re
from datetime import date, datetime

# --- employers that are IT services / consulting firms, not staffing agencies -------------
_EMPLOYER_RE = re.compile(
    r"\b(tcs|tata consultancy|infosys|wipro|hcl|accenture|capgemini|cognizant|ibm|tech mahindra|"
    r"ltimindtree|lti\b|mindtree|mphasis|hexaware|persistent|cyient|coforge|zensar|birlasoft|"
    r"genpact|deloitte|pwc|kpmg|ey\b|ernst|epam|globallogic|virtusa|infogain|brillio|nagarro|"
    r"thoughtworks|publicis|sapient|kpit|tata elxsi|l&t|larsen|sonata|happiest minds|"
    r"mastek|ness|nttdata|ntt data|dxc|atos|cgi\b|unisys|fujitsu|hitachi|sutherland|concentrix|"
    r"teleperformance|firstsource|wns\b|exl\b|ltts)")

# --- staffing ------------------------------------------------------------------------------
_STAFF_NAME = re.compile(
    r"\b(staffing|manpower|man power|recruitment|recruiters?|placements?|head ?hunt\w*|"
    r"hr (solutions?|services|consult\w*|outsourc\w*)|human resources? (solutions?|services|consult\w*)|"
    r"talent (solutions?|acquisition (partner|services)|hunt)|search (firm|partners?)|"
    r"teamlease|randstad|adecco|quess|ciel hr|xpheno|michael page|kelly services|"
    r"careernet|abc consultants|weblee|job ?consult\w*|placement consult\w*|manpower group)\b")
_HV = r"(?:hiring|recruiting|recruitment|looking|searching|seeking|requirements?|vacanc(?:y|ies)|openings?|sourcing|hire|staffing|placements?)"
_NOT_ROLE = r"(?![\w-])(?!\s+(?:servic|success|facing|relationship|partner|manag|engage|deliver|support|solution|team|base|portfolio|ops|operations|advis|experience|journey|focus))"
_CLIENT = rf"(?:(?:our|my)\s+(?:[\w-]+\s+){{0,3}}client{_NOT_ROLE}|one of (?:our|the)\s+(?:[\w-]+\s+){{0,2}}clients\b)"
_STAFF_TEXT = [
    ("hiring for a client", re.compile(rf"\b{_HV}\b[^.\n]{{0,50}}\b(?:for|on behalf of)\s+{_CLIENT}")),
    ("our client is hiring", re.compile(rf"\bour\s+(?:[\w-]+\s+){{0,2}}client{_NOT_ROLE}[^.\n]{{0,80}}\b(?:is|are)\s+(?:currently\s+)?(?:hiring|looking|seeking|recruiting|in need|searching)")),
    ("reputed/MNC client", re.compile(r"\bfor\s+(?:our|a|an|one of our)\s+(?:[\w-]+\s+){0,2}(?:reputed|esteemed|prestigious|renowned|mnc|multinational)\s+(?:[\w-]+\s+){0,2}client\b(?!s)|\b(?:reputed|mnc)\s+client\b(?!s)|\bofficial\s+vacanc")),
    ("on behalf of client", re.compile(r"\bon\s+behalf\s+of\s+(?:our|a|an|one of)\s+(?:[\w-]+\s+){0,2}client\b(?![\w-])(?!s)")),
    ("recruitment/consultancy boilerplate", re.compile(r"\b(?:we are|is)\s+(?:a|an)\s+(?:leading\s+|reputed\s+|premier\s+)?(?:recruitment|staffing|placement|manpower|hr)\s+(?:consult|firm|agency|compan|service|solution)\w*")),
    ("fee from candidate", re.compile(r"\b(?:placement|service|consultancy|registration|joining)\s+(?:fee|charges?)\b[^.\n]{0,50}\b(?:candidate|applicant|you|payable)")),
]
_STAFF_EARLY = 700
_STAFF_WEAK = {"on behalf of client"}
_STAFF_STRONG = {n for n, _ in _STAFF_TEXT}

# --- scam ----------------------------------------------------------------------------------
_FEE = re.compile(r"\b(?:registration|training|joining|interview|refundable security|kit|id[- ]?card|verification|admission|booking)\s+(?:fee|fees|deposit|charges?|amount)\b|\bpay\s+(?:rs\.?|inr|₹)?\s*\d[\d,]*\s*(?:rs\.?|inr|₹)?\s*(?:to|for)\s+(?:register|apply|join|start|confirm)|\brefundable\s+(?:security\s+)?deposit\b")
_FEE_CAND = re.compile(r"\b(?:candidates?|applicants?|selected|selection|you|your)\b")
_FEE_NEG = re.compile(r"\b(?:no|not|never|nor|without|free of|don'?t|do not|doesn'?t|does not|zero)\b[^.\n]{0,60}\b(?:fee|fees|charge|charges|money|payment|deposit)\b|\b(?:fraud\w*|scam\w*|beware|fake)\b")
_SCAM = [
    ("no interview / guaranteed job", 2, re.compile(r"\bno\s+interviews?\s+(?:required|needed|process)\b|\bjobs?\s+without\s+(?:any\s+)?interviews?\b|\bselection\s+without\s+(?:any\s+)?interviews?\b|\b100\s*%\s*(?:job\s+)?(?:guarantee|placement|selection)|\bguaranteed\s+(?:job|placement|selection)\b")),
    ("direct joining offer", 1, re.compile(r"\bdirect\s+joining\b")),
    ("WhatsApp contact number", 1, re.compile(r"\b(?:whats\s?app|wa\.me)\b[^.\n]{0,40}\b(?:\+?91[\s-]?)?[6-9]\d{9}\b|\b(?:\+?91[\s-]?)?[6-9]\d{9}\b[^.\n]{0,40}\bwhats\s?app\b|\b(?:send|share)\s+(?:your\s+)?(?:cv|resume|details)\s+(?:on|via|to|at)\s+whats\s?app|\bcontact\s+(?:us\s+)?(?:only\s+)?(?:on|via|through)\s+whats\s?app")),
    ("Telegram contact", 1, re.compile(r"\btelegram\b[^.\n]{0,40}(?:@\w+|t\.me)|\bt\.me/")),
    ("free email contact", 1, re.compile(r"[\w.+-]+@(?:gmail|yahoo|ymail|hotmail|rediffmail|aol)\.(?:com|in|co\.in)\b")),
    ("earnings per day/week claim", 2, re.compile(r"\b(?:earn|income|salary)\b[^.\n]{0,25}(?:rs\.?|inr|₹)\s*\d[\d,]*\s*(?:-|to)?\s*(?:rs\.?|inr|₹)?\s*[\d,]*\s*(?:/|per|a)\s*(?:day|daily|hour)|\bearn\s+(?:up to\s+)?(?:rs\.?|inr|₹)\s*\d[\d,]*\s*(?:per|a|/)\s*(?:day|hour)|\b(?:rs\.?|₹)\s*\d[\d,]*\s*(?:per|/)\s*day\b[^.\n]{0,30}\b(?:work from home|home)")),
    ("work-from-home data entry/typing", 2, re.compile(r"\b(?:data\s+entry|typing|form\s+filling|copy[\s-]?paste|captcha|ad\s+posting|like\s+and\s+share)\b[^.\n]{0,60}\b(?:work\s*from\s*home|wfh|home[- ]based|online\s+jobs?)|\b(?:work\s*from\s*home|wfh|home[- ]based|online\s+jobs?)\b[^.\n]{0,60}\b(?:data\s+entry|typing|form\s+filling|copy[\s-]?paste|captcha|ad\s+posting|like\s+and\s+share)")),
    ("no experience + high pay", 1, re.compile(r"\b(?:no\s+experience|any\s+qualification|10th\s+pass|12th\s+pass)\b[^.\n]{0,60}\b(?:earn|income|lakh|\d{2},\d{3})")),
    ("urgent hiring spam wording", 1, re.compile(r"\burgent\s+(?:opening|hiring|requirement)s?\b[^\n]{0,80}\b(?:call|whats\s?app|contact)\b|\bhurry\s+up\b|\blimited\s+seats\b")),
]

# --- test / junk titles --------------------------------------------------------------------
_JUNK_TITLE = [
    ("test posting title", re.compile(r"^\W*(?:test|testing|dummy|demo|sample|trial)\W*(?:[-_:#]?\s*\d+)?\W*$|^\W*(?:test|dummy|sample|demo)[\s_\-:#]*(?:job|jobs|req|requisition|posting|position|vacancy|role|opening|post|requirement|\d+)\b|\btest\s+(?:requisition\w*|req\b|posting|job|position)\b|^\W*(?:\[|\()\s*(?:test|dummy|do not apply)|\bdo not (?:apply|use|publish)\b|\bignore this\b")),
    ("placeholder title", re.compile(r"^\W*(?:custom fields?|job title|title|position|untitled|new (?:job|position|requisition)|job (?:name|opening|posting)|xyz+|abc+|asdf\w*|qwerty\w*|n/?a|none|null|undefined|tbd|to be decided|\.+|-+|\d+)\W*$|\bjob\s*title\s*here\b|\bposition\s*title\b|\[(?:job )?title\]|\{\{.*\}\}")),
]
_JUNK_COMPANY = re.compile(r"\b(?:sandbox|demo|dummy)\b")
_JUNK_TEXT = re.compile(r"lorem ipsum|dolor sit amet|\bthis is a test (?:job|posting|requisition)\b|\bsample job description\b|\bjob description goes here\b")

# --- evergreen -----------------------------------------------------------------------------
_EVERGREEN_TITLE = re.compile(
    r"\b(?:general|open|speculative|spontaneous|unsolicited)\s+(?:application|applications|apply|submission|interest)\b|"
    r"\b(?:talent|candidate|resume|cv|applicant)\s+(?:pool|community|network|pipeline|bank|database|hub)\b|"
    r"\b(?:future|upcoming|other|various|multiple)\s+(?:opportunit\w+|openings?|roles?|positions?|vacancies)\b|"
    r"\bexpressions?\s+of\s+interest\b|\bjoin\s+(?:our|the)\s+(?:talent|team|community|network)\b|"
    r"\bevergreen\b|\balways\s+hiring\b|\bnot\s+finding\s+(?:what|the right)|\bdon'?t see (?:a|your|the)|"
    r"\bsubmit\s+your\s+(?:resume|cv|profile)\b|\bapply\s+for\s+future\b|\bany\s+role\b")
_EVERGREEN_TEXT = re.compile(
    r"\b(?:this is an? (?:evergreen|ongoing|continuous)|"
    r"not (?:a )?specific (?:opening|role|position|vacancy)|no (?:specific|current) (?:opening|vacanc)|"
    r"we(?:'ll| will) keep your (?:resume|cv|profile|application) (?:on file|in our)|"
    r"future (?:openings?|opportunities)\s+(?:that|which|as they)|constantly (?:hiring|recruiting)|"
    r"pipeline (?:requisition|posting|req)|this posting is for building a pipeline)")
EVERGREEN_AGE_DAYS = 365   # active listing posted > 1 year ago
EVERGREEN_DUPS = 20        # identical postings (company+title+location+text) >= N (mass pipeline reqs)
EVERGREEN_DUPS_SPAN = 2    # ... or >= this many whose posted dates span >= EVERGREEN_SPAN_DAYS
EVERGREEN_SPAN_DAYS = 90

# --- apply process -------------------------------------------------------------------------
_SIMPLE = {"greenhouse", "lever", "ashby", "smartrecruiters", "workable", "recruitee", "breezy",
           "bamboohr", "jazzhr", "teamtailor", "pinpoint", "personio", "join", "comeet", "rippling",
           "gem", "dover", "freshteam", "zohorecruit", "jobvite", "keka", "jobsoid", "recruiterflow",
           "turbohire", "kula", "trakstar", "paylocity", "hirewand", "pyjamahr", "talentrecruit",
           "klimb", "skima", "workllama"}
_ACCOUNT = {"workday", "successfactors", "successfactors-classic", "taleo", "oraclecloud", "icims",
            "peoplestrong", "eightfold", "avature", "csod", "ultipro", "adp-workforcenow", "darwinbox",
            "zwayam", "ripplehire", "sensehq", "mynexthire", "workline", "tcs", "infosys", "accenture",
            "capgemini", "cognizant", "ibm", "jio", "tech-mahindra", "kpit", "epam", "globallogic",
            "google", "apple", "goldman-sachs", "uber", "atlassian", "dassault"}
_HOST_RULES = [  # (substring of url, class) checked first
    ("myworkdayjobs.com", "account_required"), ("successfactors", "account_required"),
    (".taleo.net", "account_required"), ("oraclecloud.com", "account_required"),
    (".icims.com", "account_required"), ("csod.com", "account_required"),
    ("greenhouse.io", "simple"), ("gh_jid=", "simple"), ("lever.co", "simple"),
    ("ashbyhq.com", "simple"), ("smartrecruiters.com", "simple"), ("workable.com", "simple"),
    ("recruitee.com", "simple"), ("breezy.hr", "simple"), ("bamboohr.com", "simple"),
    ("applytojob.com", "simple"), ("teamtailor.com", "simple"), ("pinpointhq.com", "simple"),
    ("jobs.personio", "simple"), ("jobvite.com", "simple"), ("zohorecruit", "simple"),
]


def _norm(s):
    return re.sub(r"\s+", " ", (s or "").lower()).strip()


def dup_key(row):
    """Key for counting repeat postings of the same req (company+title+first 300 chars of text)."""
    return (_norm(row.get("company")), _norm(row.get("title")), _norm(row.get("location")),
            _norm((row.get("text") or "")[:300]))


def row_date(row, now=None):
    """Posting date as date, or None; years before 2015 / future dates are garbage."""
    now = now or date.today()
    d = row.get("date_posted") or (row.get("listing") or {}).get("postedAt")
    if not d:
        return None
    try:
        dt = datetime.fromisoformat(str(d).replace("Z", "+00:00")[:19]).date()
    except ValueError:
        return None
    return dt if 2015 <= dt.year and (dt - now).days < 3 else None


def apply_process(row):
    url = (row.get("url") or "").lower()
    for sub, cls in _HOST_RULES:
        if sub in url:
            return cls
    p = (row.get("provider") or "").lower()
    if p in _SIMPLE:
        return "simple"
    if p in _ACCOUNT:
        return "account_required"
    return "unknown"


def _age_days(row, now):
    dt = row_date(row, now)
    return (now - dt).days if dt else None


def _staffing(company, title, text):
    if _EMPLOYER_RE.search(company):
        return []
    out = []
    nm = _STAFF_NAME.search(company)
    if nm:
        out.append(f"company name looks like a staffing/recruiting agency ('{nm.group(0)}')")
    hits = []
    for n, rx in _STAFF_TEXT:
        m = rx.search(text)
        if m and n in _STAFF_STRONG:
            hits.append((n, m))
    # agency posts announce the client up front; a lone weak phrase deep in the body is
    # usually consulting boilerplate ("on behalf of our client" in an asset-manager JD)
    if not nm and len(hits) == 1 and hits[0][0] in _STAFF_WEAK and hits[0][1].start() > _STAFF_EARLY:
        return []
    out += [f"{n}: '{m.group(0)[:60].strip()}'" for n, m in hits]
    return out


def job_flags(row, now=None):
    now = now or date.today()
    company = (row.get("company") or "").lower()
    title = (row.get("title") or "").lower()
    text = (row.get("text") or "").lower()
    head = text[:4000]
    reasons = {}

    r = _staffing(company, title, head)
    if r:
        reasons["staffing"] = r

    score, sc = 0, []
    fm = _FEE.search(head)
    if fm and not _FEE_NEG.search(head) and _FEE_CAND.search(head[max(0, fm.start() - 120):fm.end() + 120]):
        score += 2
        sc.append(f"asks candidate to pay a fee: '{fm.group(0)[:60]}'")
    for name, pts, rx in _SCAM:
        m = rx.search(head) or (rx.search(title) if pts >= 2 else None)
        if m:
            score += 2 if name == "direct joining offer" and rx.search(title) else pts
            sc.append(f"{name}: '{m.group(0)[:60].strip()}'")
    if score >= 2:
        reasons["scam_risk"] = sc

    jr = []
    for name, rx in _JUNK_TITLE:
        m = rx.search(title.strip())
        if m:
            jr.append(f"{name}: '{title.strip()[:60]}'")
    if _JUNK_TEXT.search(head):
        jr.append("placeholder/lorem-ipsum text")
    if len(title.strip()) < 2 or re.fullmatch(r"\d+|[a-z]\d", title.strip()):
        jr.append("title is a code/too short")
    if _JUNK_COMPANY.search(company):
        jr.append(f"test/sandbox tenant: '{company[:60]}'")
    if jr:
        reasons["test_or_junk"] = jr

    er = []
    m = _EVERGREEN_TITLE.search(title)
    if m:
        er.append(f"evergreen title: '{m.group(0)}'")
    m = _EVERGREEN_TEXT.search(head)
    if m:
        er.append(f"evergreen wording: '{m.group(0)[:60]}'")
    dc, span = row.get("dup_count") or 0, row.get("dup_span_days") or 0
    if dc >= EVERGREEN_DUPS_SPAN and span >= EVERGREEN_SPAN_DAYS:
        er.append(f"same company+title+location+text re-posted {dc} times over {span} days")
    elif dc >= EVERGREEN_DUPS:
        er.append(f"{dc} identical postings (same company+title+location+text)")
    age = _age_days(row, now)
    if age is not None and age > EVERGREEN_AGE_DAYS:
        er.append(f"posted {age} days ago and still listed")
    if er:
        reasons["evergreen_risk"] = er

    flags = {k: k in reasons for k in ("staffing", "scam_risk", "test_or_junk", "evergreen_risk")}
    return {**flags, "apply_process": apply_process(row), "dup_count": dc, "reasons": reasons,
            "hidden": any(flags.values())}
