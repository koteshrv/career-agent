"""
extractor/site_facts.py - "site facts first": values the job site itself states in a
structured place (JSON-LD JobPosting, a labelled header line such as "Time type: Full time" or
"Experience: 4 - 6 Years", the ATS list record, Work at a Startup fields), mapped to
ENRICHMENT_V2 keys. site_facts(row) returns only keys it could read with certainty, plus
"site_fields" (the list of those keys). Unknown is omitted, never guessed.

The AI is told these values (ai_extractor.build_batch_extraction_prompt) and does not output
them; merge_site_facts() puts them over whatever the model returned.

row keys read (all optional): location, payload (JSON-LD / HTML with ld+json / detail JSON,
str or parsed), raw_description | text, listing (ATS list record), detail_locations, and the
Work at a Startup fields salary / equity / sponsors_visa / min_experience / job_type / skills
(top level, or camelCase under row["job"]).
"""
import html
import json
import math
import re
from typing import Dict, List, Optional, Tuple

from extractor import rules_extract

# keys the model still fills from the text: site values first, the model's appended
UNION_KEYS = ("tech_stack", "required_skills")

_UNKNOWN = {"", "unavailable", "n/a", "na", "none", "null", "-", "not specified", "not available", "unknown", "other"}


def _clean(v) -> Optional[str]:
    if not isinstance(v, str):
        return None
    v = " ".join(html.unescape(v).replace("\x00", "").split())
    return None if v.lower() in _UNKNOWN else v


def _round(v: float):
    return int(v) if v == int(v) else round(v, 2)


# ------------------------------------------------------------------ salary
_CUR = {"₹": "INR", "rs": "INR", "inr": "INR", "rupees": "INR", "$": "USD", "us$": "USD", "usd": "USD",
        "€": "EUR", "eur": "EUR", "£": "GBP", "gbp": "GBP", "cad": "CAD", "c$": "CAD", "aud": "AUD",
        "a$": "AUD", "sgd": "SGD", "s$": "SGD", "aed": "AED", "chf": "CHF"}
_UNITS = {"k": 1e3, "thousand": 1e3, "l": 1e5, "lakh": 1e5, "lakhs": 1e5, "lac": 1e5, "lacs": 1e5, "lpa": 1e5,
          "m": 1e6, "mn": 1e6, "million": 1e6, "cr": 1e7, "crore": 1e7, "crores": 1e7}
_INDIAN_UNITS = {"l", "lakh", "lakhs", "lac", "lacs", "lpa", "cr", "crore", "crores"}
_AMT = r"\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d+)?|\d+(?:\.\d+)?"
_CSYM = r"₹|Rs\.?|INR|US\$|USD|C\$|A\$|S\$|\$|€|EUR|£|GBP|CAD|AUD|SGD|AED|CHF|Rupees"
_UNIT = r"lpa|lakhs?|lacs?|crores?|cr|thousand|mn|million|k|l|m"
_MONEY = re.compile(
    rf"(?P<c1>{_CSYM})?\s*(?P<a>{_AMT})\s*(?P<ua>{_UNIT})?(?![\w])"
    rf"(?:\s*(?:-|–|—|to)\s*(?P<c2>{_CSYM})?\s*(?P<b>{_AMT})\s*(?P<ub>{_UNIT})?(?![\w]))?"
    rf"(?:\s*(?P<c3>INR|USD|EUR|GBP|CAD|AUD|SGD|AED|CHF)\b)?", re.I)
_PERIODS = (("hour", re.compile(r"hourly|/\s*h(?:ou)?r\b|per\s+hour|an\s+hour", re.I)),
            ("month", re.compile(r"monthly|/\s*mo(?:nth)?\b|per\s+month|a\s+month|\bp\.?m\.?\b", re.I)),
            ("year", re.compile(r"annual|yearly|/\s*(?:yr|year|annum)\b|per\s+(?:year|annum)|a\s+year|\bp\.?a\.?\b|\blpa\b", re.I)))


def _amount(s: str) -> Optional[float]:
    try:
        return float(s.replace(",", ""))
    except ValueError:
        return None


def parse_salary(s, default_period: Optional[str] = "year") -> Dict:
    """
    "$148K - $190K", "₹15L - ₹25L", "₹8,00,000 - ₹12,00,000", "15-25 LPA", "INR 6 - 9 Lakhs",
    "$6K / monthly", "$40 - $60 / hourly" -> salary_min/max, currency, salary_period; {} when the
    amount, the currency or the period cannot be read. A period nobody states is only assumed from
    `default_period` (yearly: boards print annual pay without a unit) or from lakh/LPA.
    """
    s = _clean(s)
    if not s or len(s) > 90:
        return {}
    m = _MONEY.search(s)
    if not m:
        return {}
    sym = (m.group("c1") or m.group("c2") or m.group("c3") or "").lower().rstrip(".")
    unit_a, unit_b = (m.group("ua") or "").lower(), (m.group("ub") or "").lower()
    indian = (unit_b or unit_a) in _INDIAN_UNITS
    cur = _CUR.get(sym) or ("INR" if indian else None)
    if cur is None or (indian and cur != "INR"):
        return {}
    lo = _amount(m.group("a"))
    hi = _amount(m.group("b")) if m.group("b") else None
    if lo is None or (m.group("b") and hi is None):
        return {}
    lo *= _UNITS.get(unit_a or unit_b, 1)  # "15-25 LPA", "$120-150K": one unit covers both ends
    if hi is not None:
        hi *= _UNITS.get(unit_b or unit_a, 1)
    period = next((p for p, rx in _PERIODS if rx.search(s[m.end():] + " " + s[:m.start()])), None)
    stated = period is not None
    period = period or ("year" if indian else default_period)
    if period is None or lo <= 0 or (hi is not None and hi < lo):
        return {}
    if not stated and not indian and max(lo, hi or 0) < 1000:  # "₹40 - ₹65": a placeholder, not yearly pay
        return {}
    out = {"salary_min": _round(lo), "salary_max": _round(hi) if hi is not None else None,
           "currency": cur, "salary_period": period}
    return out


# ------------------------------------------------------------------ experience
_N = r"(\d{1,2}(?:\.\d+)?)"
_YRS = r"(?:years?|yrs?|y)"
_EXP_RANGE = re.compile(rf"^(?:min(?:imum)?\.?\s+|at\s+least\s+)?{_N}\s*(?:{_YRS}\s*)?(?:-|–|—|to)\s*{_N}\s*(\+)?\s*(?P<u>{_YRS}|months?|mos?)?\b", re.I)
_EXP_ONE = re.compile(rf"^(?:min(?:imum)?\.?\s+|at\s+least\s+)?{_N}\s*\+?\s*(?P<u>{_YRS}|months?|mos?)\b\s*\+?", re.I)
_MORE_YEARS = re.compile(rf"\d\s*\+?\s*(?:{_YRS}|months?)\b", re.I)


def parse_experience(s, unit_optional: bool = False) -> Optional[Tuple[int, Optional[int]]]:
    """
    "6+ years", "3-5 Years", "2 to 4 yrs", "4 years to 6 years", "Minimum 3 year", "Any (new grads ok)",
    "6-12 months" -> (min, max|None) in whole years; None when it is not one plain statement of years
    ("5+ years in X and 2+ years in Y", "Fresher and Experienced both can apply").
    `unit_optional` also takes a bare "4 - 6" (a labelled "Experience:" value).
    """
    s = _clean(s)
    if not s:
        return None
    if re.match(r"^any\b.*(?:new grads?|fresher|entry)", s, re.I) or re.fullmatch(r"freshers?", s, re.I):
        return (0, None)
    m = _EXP_RANGE.match(s)
    if m:
        lo, hi, plus, unit, end = float(m.group(1)), float(m.group(2)), m.group(3), (m.group("u") or "").lower(), m.end()
        if not unit and not unit_optional:
            return None
        if plus:
            hi = None
    else:
        m = _EXP_ONE.match(s)
        if m:
            lo, hi, unit, end = float(m.group(1)), None, m.group("u").lower(), m.end()
        elif unit_optional and (m := re.fullmatch(rf"{_N}\s*\+?", s)):
            lo, hi, unit, end = float(m.group(1)), None, "y", m.end()
        else:
            return None
    if _MORE_YEARS.search(s[end:]) or (hi is not None and hi < lo):
        return None
    if unit.startswith("m"):
        lo, hi = lo / 12, (hi / 12 if hi is not None else None)
    if lo > 50 or (hi is not None and hi > 50):
        return None
    return (int(math.floor(lo)), int(math.ceil(hi)) if hi is not None else None)


# ------------------------------------------------------------------ small mappers
def map_employment_type(v) -> Optional[str]:
    """full_time/part_time/contract/internship/temporary, or None ("OTHER", "Hiring Now", a list of two kinds)."""
    if isinstance(v, list):
        got = {map_employment_type(x) for x in v} - {None}
        return got.pop() if len(got) == 1 else None
    v = _clean(v)
    return rules_extract._map_etype(v.replace("_", " ")) if v and len(v) <= 50 else None


def parse_equity(v) -> Optional[bool]:
    """Any stated equity figure -> True. A missing one says nothing, so never False."""
    v = _clean(v)
    return True if v and re.search(r"\d", v) else None


def parse_yc_visa(v) -> Optional[bool]:
    """Work at a Startup: "Will sponsor" -> True; "US citizen/visa only" (US work authorisation required)
    -> False; "US citizenship/visa not required" says nothing about sponsoring -> None."""
    v = (_clean(v) or "").lower()
    if v.startswith("will sponsor"):
        return True
    return False if "only" in v and "citizen" in v else None


def map_remote(v) -> Optional[str]:
    v = (_clean(v) or "").lower()
    if "hybrid" in v:
        return "hybrid"
    if re.search(r"\b(?:remote|telecommute|work from home|wfh|virtual)\b", v):
        return "remote"
    if re.search(r"\bon[- ]?site\b|\bin[- ]office\b|\bwork from office\b|\bin[- ]person\b", v):
        return "onsite"
    return None


_DEG = (("phd", re.compile(r"ph\.?\s?d|doctora", re.I), None),
        ("masters", re.compile(r"master|post[- ]?graduat|m\.?\s?tech|\bmba\b|\bmca\b|m\.?\s?sc\b|m\.?\s?com\b", re.I), re.compile(r"\bM\.?[ESA]\b")),
        ("bachelors", re.compile(r"bachelor|graduat|b\.?\s?tech|b\.?\s?sc\b|b\.?\s?com\b|\bbca\b|\bbba\b", re.I), re.compile(r"\bB\.?[ESA]\b")),
        ("diploma", re.compile(r"diploma", re.I), None))
_RANK = {"diploma": 0, "bachelors": 1, "masters": 2, "phd": 3}


def map_degree(v) -> Optional[str]:
    """The lowest level the text accepts ("BCom/MCom" -> bachelors). 'none'/'any' are never guessed."""
    if isinstance(v, dict):
        v = v.get("credentialCategory") or v.get("name")
    v = _clean(v)
    if not v or len(v) > 120 or re.search(r"\bH\.?\s?S\b|\b(?:12th|hsc|high school|secondary)\b", v, re.I):
        return None  # "H.S/Graduation" accepts school leavers: the lowest level is not a degree
    levels = [k for k, ci, cs in _DEG if ci.search(v) or (cs and cs.search(v))]
    if not levels and re.search(r"\bdegree\b", v, re.I):
        levels = ["bachelors"]  # a bare "degree" is at least a bachelor's
    return min(levels, key=_RANK.get) if levels else None


def _skill_list(v) -> List[str]:
    if isinstance(v, str):
        v = re.split(r"[,;\n|•]", v)
    out: List[str] = []
    for x in v if isinstance(v, list) else []:
        x = _clean(x)
        if x and len(x) <= 40 and x.lower() not in {o.lower() for o in out}:
            out.append(x)
    return out if len(out) <= 25 else []  # a 40-item "skills" blob is prose, not tags


def _skills(skills: List[str]) -> Dict:
    tech, other = rules_extract.split_skills(skills) if skills else ([], [])
    return {k: v for k, v in (("tech_stack", tech[:20]), ("required_skills", other[:15])) if v}


# ------------------------------------------------------------------ locations
_CITY_ALIAS = {"bangalore": "Bengaluru", "gurgaon": "Gurugram", "bombay": "Mumbai", "madras": "Chennai",
               "calcutta": "Kolkata", "trivandrum": "Thiruvananthapuram", "poona": "Pune"}
_NOT_CITY = re.compile(r"\b(?:remote|india|multiple|hybrid|various|anywhere|worldwide|locations?|pan|nationwide)\b|\d", re.I)


def locations(location, detail_locations=None) -> Dict:
    """cities (Indian places, canonical names) and location_country (when every named place agrees)."""
    from database import geo
    if isinstance(detail_locations, list) and detail_locations:
        raw = detail_locations
    else:
        raw = re.split(r"\s*[|;]\s*", location) if isinstance(location, str) else []
    cities, countries = [], set()
    for seg in [x for x in raw if isinstance(x, str) and x.strip()][:60]:
        cc = geo.infer_country(seg)[0]
        if cc:
            countries.add(cc)
        first = re.sub(r"\(.*?\)", "", seg.split(",")[0])
        first = re.sub(r"^\s*(?:IN|IND|Remote|Hybrid)\s*[-:–]\s*", "", first, flags=re.I).strip()
        if cc == "IN" and first and len(first.split()) <= 3 and not _NOT_CITY.search(first):
            c = _CITY_ALIAS.get(first.lower(), first.title() if first.isupper() else first)
            if c not in cities:
                cities.append(c)
    out: Dict = {}
    if cities:
        out["cities"] = cities[:10]
    if len(countries) == 1:
        out["location_country"] = countries.pop()
    return out


# ------------------------------------------------------------------ JSON-LD
def _loads(s):
    try:
        return json.loads(s)
    except ValueError:
        return None


def jobposting(payload) -> Optional[Dict]:
    """The JobPosting inside a payload: a parsed dict/list, a JSON string, or HTML with ld+json."""
    objs = []
    if isinstance(payload, (dict, list)):
        objs = [payload]
    elif isinstance(payload, str):
        if payload.lstrip()[:1] in "{[":
            objs = [_loads(payload)]
        elif "ld+json" in payload:
            objs = [_loads(m.group(1)) for m in re.finditer(r"<script[^>]*ld\+json[^>]*>(.*?)</script>", payload, re.S | re.I)]

    def walk(o):
        if isinstance(o, list):
            return next((r for r in map(walk, o) if r), None)
        if isinstance(o, dict):
            t = o.get("@type")
            if t == "JobPosting" or (isinstance(t, list) and "JobPosting" in t) or "employmentType" in o or "baseSalary" in o:
                return o
            return walk(o["@graph"]) if "@graph" in o else None
    return next((r for r in map(walk, objs) if r), None)


def _num(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(str(v).replace(",", ""))
    except ValueError:
        return None
    return f if f > 0 else None


_PERIOD_WORD = {"year": "year", "yearly": "year", "annual": "year", "annually": "year", "month": "month",
                "monthly": "month", "hour": "hour", "hourly": "hour"}


def _salary_obj(currency, lo, hi, unit) -> Dict:
    cur = _clean(currency)
    cur = cur.upper() if cur and re.fullmatch(r"[A-Za-z]{3}", cur) else None
    lo, hi = _num(lo), _num(hi)
    if lo is None:
        lo, hi = hi, None
    period = _PERIOD_WORD.get((_clean(unit) or "").lower())
    if not (cur and period and lo) or (hi and hi < lo):  # placeholders: 0, "", no currency, UNAVAILABLE
        return {}
    return {"salary_min": _round(lo), "salary_max": _round(hi) if hi and hi != lo else None,
            "currency": cur, "salary_period": period}


def _ld_salary(js: Dict) -> Dict:
    bs = js.get("baseSalary")
    if not isinstance(bs, dict):
        return {}
    v = bs.get("value")
    v = v if isinstance(v, dict) else {"value": v}
    lo = v.get("minValue") if _num(v.get("minValue")) else v.get("value")
    return _salary_obj(bs.get("currency") or js.get("salaryCurrency"), lo, v.get("maxValue"), v.get("unitText"))


def _ld_experience(js: Dict) -> Optional[Tuple[int, Optional[int]]]:
    e = js.get("experienceRequirements")
    if isinstance(e, list) and len(e) == 1:
        e = e[0]
    if isinstance(e, dict):
        mo = _num(e.get("monthsOfExperience"))
        return (int(mo // 12), None) if mo is not None else None
    return parse_experience(e) if isinstance(e, str) else None


def _addr_country(js: Dict) -> Optional[str]:
    from database import geo
    loc = js.get("jobLocation")
    codes = set()
    for l in loc if isinstance(loc, list) else [loc]:
        c = ((l.get("address") or {}).get("addressCountry") if isinstance(l, dict) and isinstance(l.get("address"), dict) else None)
        c = _clean(c.get("name") if isinstance(c, dict) else c)
        if c:
            codes.add(c.upper() if re.fullmatch(r"[A-Za-z]{2}", c) else geo.infer_country(c)[0])
    return codes.pop() if len(codes) == 1 and None not in codes else None


def jsonld_facts(js: Dict) -> Dict:
    out: Dict = _ld_salary(js)
    exp = _ld_experience(js)
    if exp:
        out["yoe_min"], out["yoe_max"] = exp
    if (et := map_employment_type(js.get("employmentType"))):
        out["employment_type"] = et
    if str(js.get("jobLocationType") or "").upper() == "TELECOMMUTE":
        out["remote_policy"] = "remote"
    if (deg := map_degree(js.get("educationRequirements"))):
        out["degree_required"] = deg
    out.update(_skills(_skill_list(js.get("skills"))))
    if (cc := _addr_country(js)):
        out["location_country"] = cc
    return out


# ------------------------------------------------------------------ labelled header lines
_LABEL = re.compile(r"^\s*([A-Za-z][A-Za-z .\/&-]{1,34}?)\s*:\s*(\S.*)$")
_LABELS = {
    "experience": ("experience", "years of experience", "min experience", "minimum experience", "experience range",
                   "exp", "exp range", "experience required", "work experience", "total experience"),
    "employment": ("time type", "job type", "jobtype", "employment type", "type of employment", "worker type", "position type"),
    "workplace": ("workplace", "workplace type", "work mode", "work model", "work location type"),
    "salary": ("salary", "salary range", "compensation", "ctc", "pay range", "base pay"),
    "skills": ("skills", "must have skills", "key skills", "primary skills", "technical skills", "skill set"),
    "education": ("educational qualification", "qualification", "qualifications", "education", "minimum qualification"),
    "notice": ("notice period",),
    "country": ("country",),
}
_LABEL_KIND = {l: k for k, ls in _LABELS.items() for l in ls}


def header_labels(text) -> Dict[str, str]:
    """First value per label kind from the labelled lines at the top of a fetched JD (the detail modules
    write "Time type: Full time" and "Location: X | Experience: 1 - 3 Years" under the title)."""
    out: Dict[str, str] = {}
    for ln in text.split("\n")[1:25] if isinstance(text, str) else []:
        if len(ln) > 300:
            break
        for seg in ln.split(" | "):
            m = _LABEL.match(seg)
            kind = m and _LABEL_KIND.get(m.group(1).strip().lower())
            if kind and kind not in out:
                out[kind] = m.group(2).strip()
    return out


def label_facts(labels: Dict[str, str]) -> Dict:
    out: Dict = {}
    if "experience" in labels and (e := parse_experience(labels["experience"], unit_optional=True)):
        out["yoe_min"], out["yoe_max"] = e
    if "employment" in labels and (et := map_employment_type(labels["employment"])):
        out["employment_type"] = et
    if "workplace" in labels and (wp := map_remote(labels["workplace"])):
        out["remote_policy"] = wp
    if "salary" in labels:
        out.update(parse_salary(labels["salary"]))
    if "skills" in labels:
        out.update(_skills(_skill_list(labels["skills"])))
    if "education" in labels and (deg := map_degree(labels["education"])):
        out["degree_required"] = deg
    if "notice" in labels:
        v = labels["notice"].lower()
        m = re.match(r"(\d{1,3})\s*(day|week|month)", v)
        if v.startswith("immediate"):
            out["notice_period_days"] = 0
        elif m:
            out["notice_period_days"] = int(m.group(1)) * {"day": 1, "week": 7, "month": 30}[m.group(2)]
    if "country" in labels and len(labels["country"]) < 40:
        from database import geo
        if (cc := geo.infer_country(labels["country"])[0]):
            out["location_country"] = cc
    return out


# ------------------------------------------------------------------ list record / Work at a Startup
def _g(d: Dict, *keys):
    for k in keys:
        if d.get(k) not in (None, "", [], "None"):
            return d[k]
    return None


def record_facts(src: Dict) -> Dict:
    """Facts from an ATS list record or a Work at a Startup record (snake_case list row, camelCase detail)."""
    out: Dict = {}
    sal = _g(src, "salary", "salaryRange")
    if isinstance(sal, dict):  # getro list record {currency, min, max}: amounts are yearly there
        out.update(_salary_obj(sal.get("currency"), sal.get("min"), sal.get("max"), sal.get("period") or sal.get("unit") or "year"))
    elif isinstance(sal, str):
        out.update(parse_salary(sal, default_period="year"))
    exp = _g(src, "min_experience", "minExperience")
    if isinstance(exp, str) and (e := parse_experience(exp)):
        out["yoe_min"], out["yoe_max"] = e
    if (et := map_employment_type(_g(src, "job_type", "jobType"))):
        out["employment_type"] = et
    if parse_equity(_g(src, "equity", "equityRange")):
        out["has_equity"] = True
    visa = parse_yc_visa(_g(src, "sponsors_visa", "sponsorsVisa"))
    if visa is not None:
        out["visa_sponsorship"] = visa
    if isinstance(_g(src, "skills"), list):
        out.update(_skills(_skill_list(src["skills"])))
    return out


# ------------------------------------------------------------------ entry points
def site_facts(row: Dict) -> Dict:
    """ENRICHMENT_V2 keys the job site states for `row`, plus "site_fields" (those keys); {} when none.
    Per key: JSON-LD, then the list/WaaS record, then labelled header lines. A range the site states
    open-ended ("6+ years", one salary figure) owns its max as None, so the model cannot invent one."""
    if not isinstance(row, dict):
        return {}
    layers = []
    if (js := jobposting(row.get("payload"))):
        layers.append(jsonld_facts(js))
    layers += [record_facts(s) for s in (row.get("job"), row.get("listing"), row) if isinstance(s, dict)]
    layers.append(label_facts(header_labels(row.get("raw_description") or row.get("text"))))
    facts: Dict = {}
    for layer in layers:
        for k, v in layer.items():
            facts.setdefault(k, v)
    job = row.get("job") if isinstance(row.get("job"), dict) else {}
    loc = row.get("location") or job.get("location")
    for k, v in locations(loc, row.get("detail_locations")).items():
        facts.setdefault(k, v)
    if "remote_policy" not in facts and isinstance(loc, str) and len(loc) < 200 and map_remote(loc):
        facts["remote_policy"] = map_remote(loc)
    if "yoe_min" in facts:
        facts.setdefault("yoe_max", None)
    if not facts:
        return {}
    facts["site_fields"] = sorted(facts)
    return facts


def _fmt(v) -> str:
    return ",".join(v) if isinstance(v, list) else "null" if v is None else json.dumps(v) if isinstance(v, bool) else str(v)


def known_line(facts: Dict) -> str:
    """Compact prompt text for one posting: 'yoe_min=3 yoe_max=null employment_type=full_time ...'."""
    return " ".join(f"{k}={_fmt(facts[k])}" for k in facts.get("site_fields") or [])


def merge_site_facts(meta: Dict, facts: Optional[Dict]) -> Dict:
    """Site facts override the model for their keys (skill lists: site values first, the model's after);
    meta["site_fields"] records what the site supplied. A failed model answer ({}) stays {}."""
    if not meta or not facts:
        return meta
    fields = facts.get("site_fields") or []
    for k in fields:
        if k in UNION_KEYS:
            seen = {x.lower() for x in facts[k]}
            meta[k] = (facts[k] + [x for x in meta.get(k) or [] if x.lower() not in seen])[:20 if k == "tech_stack" else 15]
        else:
            meta[k] = facts[k]
    meta["site_fields"] = list(fields)
    return meta
