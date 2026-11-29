"""
Deterministic (no-AI) job attributes, computed at push time and stored under
structured_metadata.rules, so every job can be ranked before (or without) AI
enrichment. extract() returns only the keys it found:

    v                 1 (bump when the rules change meaningfully)
    yoe_min, yoe_max  float years from explicit statements ("3-5 years", "5+ yrs",
                      "minimum 7.5 years"): the overall requirement, i.e. the largest
                      stated minimum (and its max) that is not a sub-requirement
                      ("... with 2+ years in X") or under "preferred"
    seniority         intern|junior|mid|senior|staff|principal|executive - from the
                      title, else from yoe_min: <2 junior, 2-4 mid, 5+ senior. Years
                      alone never give staff/principal/executive: those are titles.
    skills            canonical names from config/skills.json, first-seen order, <= 50
    salary_min/max    annual amount in `currency` (a monthly figure is annualised),
                      except salary_period "hour", which keeps the hourly figures
    currency          INR|USD|EUR|GBP|CAD|AUD|SGD|AED|CHF
    salary_period     year|month|hour - as stated (or implied by LPA/lakh)
    workplace         remote|hybrid|onsite (hybrid beats remote)
    visa_sponsorship  true / false when the text says so
    education         none|associates|bachelors|masters|phd - the lowest level accepted
    employment_type   full_time|part_time|contract|internship|temporary

promote() copies yoe and skills into the top-level keys the API ranks on, only
where the AI left them empty.
"""
import html
import json
import math
import os
import re
from typing import Dict, List, Optional

_TEXT_CAP = 100_000  # some JDs carry 50 KB of page chrome before the requirements
_TAGS = re.compile(r"<[^>]{0,500}>")
# Career sites append other postings ("Similar jobs ... Experience: 2-5 years"); they are not this job.
_OTHER_JOBS = re.compile(r"\b(?:similar|related|recommended|other)\s+(?:jobs|positions|openings|roles|vacancies)\b|"
                         r"\bjobs\s+you\s+may\s+(?:like|be\s+interested\s+in)\b|\bpeople\s+also\s+viewed\b", re.I)

# ------------------------------------------------------------------ years of experience

_WORDNUM = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
            "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15, "twenty": 20}
_N = r"(\d{1,2}(?:\.\d{1,2})?|" + "|".join(_WORDNUM) + r")(?:\s*\(\d{1,2}\))?"
_YR = r"(?:years?(?:\(s\))?|yrs?|ans|années|años|anos|anni|jaar|jahren?)(?![a-z])"
_DASH = r"(?:-|–|—|to|and|à|a|bis|et|y|und)"
_YOE = re.compile(
    r"(?<![\w.,/-])(?:"
    rf"{_N}\s*\+?\s*(?:{_YR}\s*)?{_DASH}\s*{_N}\s*\+?\s*{_YR}"                       # 1,2: range
    rf"|(?:minimum|min\.?|at\s*least|over|more\s+than|in\s+excess\s+of|no\s+less\s+than|au\s+moins|mindestens|almeno|meer\s+dan)"
    rf"\s*(?:of\s+)?{_N}\s*\+?\s*{_YR}"                                            # 3: stated minimum
    rf"|{_N}\s*-?\s*(?:\+|plus)\s*{_YR}"                                           # 4: N+ years
    rf"|{_N}\s*{_YR}(?:\s*(?:\+|plus|or\s+more|and\s+above|or\s+above|&\s*above))?"  # 5: bare
    r")",
    re.I,
)
_EXP_AFTER = re.compile(r"experien|expérience|erfahrung|esperienza|ervaring|\bexp\b|expertise|background|track record|hands[- ]on|working\s+(?:in|with|on|as)"
                        r"|\bin\s+(?:a|an|the)?\s*(?:similar|relevant|related)|relevant|professional|industry|post[- ]qual", re.I)
_EXP_BEFORE = re.compile(r"experien|expérience|erfahrung|\bexp\b|\bexp\.|expertise|\byoe\b|\btenure\b", re.I)
_BAD_AFTER = re.compile(r"\s*(?:ago|old\b|of\s+age|(?:of\s+)?(?:full[- ]time\s+)?(?:education|schooling)|of\s+(?:its|our|the)\s|warranty|in\s+business|contract|bond|lock|"
                        r"of\s+(?:history|existence|legacy|heritage|operations?|excellence|innovation|service\s+to)"
                        r"|(?:from|after)\s+(?:graduation|joining|the\s+date))", re.I)
_BAD_BEFORE = re.compile(r"(?:within|after|founded|established|since|past|last|next|aged?|age\s+of|bond|contract|"
                         r"duration|period|term|warranty|up\s*to|maximum|max\.?|less\s+than|under|almost|nearly|"
                         r"history\s+of|for\s+(?:over|more\s+than|nearly|almost)|depuis\s+(?:plus\s+de\s+)?|fort\s+de)\s*(?:of\s+)?(?:the\s+)?$", re.I)
# "9-14 years of experience with 3 to 5 years in SAP BTP": the second figure is a
# sub-requirement, and so is anything under "preferred" / "nice to have".
_SUBORDINATE = re.compile(r"(?:\bwith|\bincluding|\bincl\.?|of\s+which|\bideally|\bpreferably|\bplus|\band)\s+"
                          r"(?:at\s+least\s+|a\s+minimum\s+of\s+|minimum\s+|min\.?\s+|over\s+|an?\s+additional\s+)?$", re.I)
_YR_RX = re.compile(_YR, re.I)
_SENTENCE_END = re.compile(r"[.;!?](?:\s|$)")
_REQUIRED = re.compile(r"requir|minimum|must|mandatory|essential|basic", re.I)
_PREF_HEAD = re.compile(r"\b(?:preferred|nice[- ]to[- ]have|bonus|good[- ]to[- ]have)\s+(?:qualifications?|skills|"
                        r"experience|requirements)\b", re.I)
_REQ_HEAD = re.compile(r"\b(?:minimum|basic|required|must[- ]have)\s+(?:qualifications?|skills|experience|requirements)\b|"
                       r"\brequirements\s*:", re.I)
_PREFERRED = re.compile(r"prefer|nice[- ]to[- ]have|bonus|good[- ]to[- ]have|advantage", re.I)


def _last(rx, s: str) -> int:
    return max((m.end() for m in rx.finditer(s)), default=-1)


def _num(s: Optional[str]) -> Optional[float]:
    if s is None:
        return None
    s = s.lower()
    try:
        return float(_WORDNUM[s]) if s in _WORDNUM else float(s)
    except ValueError:  # "1.2.3"
        return None


def _yoe(text: str):
    best = None
    for m in _YOE.finditer(text):
        g = m.groups()
        before = text[max(0, m.start() - 40):m.start()]
        after = text[m.end():m.end() + 80]
        if _BAD_AFTER.match(after) or _BAD_BEFORE.search(before):
            continue
        exp = _EXP_AFTER.search(after) or _EXP_BEFORE.search(text[max(0, m.start() - 60):m.start()])
        if g[0] is not None:
            lo, hi = _num(g[0]), _num(g[1])
        elif g[2] is not None:
            lo, hi = _num(g[2]), None
        elif g[3] is not None:
            lo, hi = _num(g[3]), None
        else:
            lo, hi = _num(g[4]), None
            if not exp:  # a bare "5 years" needs an experience word nearby
                continue
        if lo is None or (g[0] is not None and hi is None):
            continue
        if not exp and lo > 15:  # "over 25 years" with no experience word is the company's age
            continue
        if lo > 40 or (hi is not None and (hi > 40 or hi < lo)):
            continue
        if _SUBORDINATE.search(before) and _YR_RX.search(text[max(0, m.start() - 80):m.start()]):
            continue
        if not _REQUIRED.match(m.group(0)):  # "Good to have: NA. Minimum 12 years" is required
            window = _SENTENCE_END.split(text[max(0, m.start() - 120):m.start()])[-1]  # this sentence
            if _last(_PREFERRED, window) > _last(_REQUIRED, window):
                continue
            section = text[max(0, m.start() - 1500):m.start()]  # "Preferred qualifications:" heading above
            if _last(_PREF_HEAD, section) > _last(_REQ_HEAD, section):
                continue
        if best is None or lo > best[0]:
            best = (lo, hi)
    return best


# ------------------------------------------------------------------ seniority

_SENIORITY_TITLE = [  # first match wins
    ("intern", re.compile(r"\b(?:intern|internship|trainee|apprentice(?:ship)?|co-?op|working\s+student|"
                          r"praktikant|stagiaire|summer\s+analyst)\b", re.I)),
    ("executive", re.compile(r"\b(?:director|vice\s+president|s?vp|evp|head\s+of|head|chief|president|managing\s+partner|"
                             r"general\s+manager)\b|\b(?:c[etfoims]o|ciso|cxo)\b(?!\s+(?:advisory|office|organi[sz]ation|"
                             r"team|practice|services|staff))", re.I)),
    ("principal", re.compile(r"\b(?:principal|distinguished)\b", re.I)),
    ("staff", re.compile(r"\bstaff\s+(?:\w+\s+)?(?:engineer|scientist|developer|designer|architect|analyst|"
                         r"researcher|product|technical|program|software|data|machine|ml|security)", re.I)),
    ("senior", re.compile(r"\b(?:senior|sr\.?|lead(?!\s+generation)|leader|avp|expert|level\s*[34])\b", re.I)),
    ("senior", re.compile(r"\b(?:III|IV)\b|\s[34](?:\s*$|\s*[-,(|])")),
    ("junior", re.compile(r"\b(?:junior|jr\.?|entry[- ]level|graduate|fresher|new\s+grad|level\s*1)\b|"
                          r"\bassociate\b(?!\s+(?:manager|vice|principal))", re.I)),
    ("junior", re.compile(r"\s(?:I|1)(?:\s*$|\s*[-,(|])")),
    ("mid", re.compile(r"\b(?:mid[- ]?level|intermediate|level\s*2)\b", re.I)),
    ("mid", re.compile(r"\bII\b|\s2(?:\s*$|\s*[-,(|])")),
]


def _seniority(title: str, yoe_min: Optional[float]) -> Optional[str]:
    for level, rx in _SENIORITY_TITLE:
        if rx.search(title):
            return level
    if yoe_min is None:
        return None
    return "junior" if yoe_min < 2 else "mid" if yoe_min < 5 else "senior"


# ------------------------------------------------------------------ skills

_SKILLS_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config", "skills.json")
# Cased aliases that are also everyday words ("Chef", "Lean"), held to the Go/R/C list rule.
_LIST_ONLY = {"Chef", "Puppet", "Unity", "Lean"}
_skills = None  # (insensitive regex, cased regex, list-only regex, alias -> name, name -> type)


def _trie(words) -> str:
    """One regex for many literals, as a character trie: a flat 1,500-way alternation is ~50x slower."""
    root: Dict = {}
    for w in words:
        node = root
        for ch in w:
            node = node.setdefault(ch, {})
        node[""] = {}

    def emit(node):
        alts = [re.escape(ch) + emit(sub) for ch, sub in sorted(node.items()) if ch]
        if not alts:
            return ""
        body = alts[0] if len(alts) == 1 else "(?:" + "|".join(alts) + ")"
        return f"(?:{body})?" if "" in node else body

    return f"(?:{emit(root)})"


def _skill_tables():
    """
    config/skills.json, loaded once. An alias written all lowercase matches in any
    case; an alias with a capital ("React", "Excel", "Go") matches only as written,
    so "react to", "excel at" and "go to" are not skills. A cased alias of one or
    two letters (Go, R, C), or one in _LIST_ONLY, also needs list punctuation next
    to it ("Python, Go,").
    """
    global _skills
    if _skills is None:
        with open(_SKILLS_PATH, encoding="utf-8") as f:
            entries = json.load(f)
        to_name, types, lower, cased, short = {}, {}, [], [], []
        for e in entries:
            types[e["name"]] = e.get("type", "tech")
            for a in e.get("aliases") or []:
                key = a if a != a.lower() else a.lower()
                to_name.setdefault(key, e["name"])
                (short if a != a.lower() and (len(a) <= 2 or a in _LIST_ONLY) else cased if a != a.lower() else lower).append(key)

        def rx(terms, flags=0):
            return re.compile(rf"(?<![\w+#.&/-]){_trie(terms)}(?![\w+#&]|-\w)", flags)

        _skills = (rx(lower, re.I), rx(cased), rx(short), to_name, types)
    return _skills


_LIST_BEFORE = re.compile(r"(?:[,/(]|\band|\bor)\s*$")
_LIST_AFTER = re.compile(r"\s*(?:[,/)]|and\b|or\b)")


def _skills_in(text: str) -> List[str]:
    lower, cased, short, to_name, _ = _skill_tables()
    hits = []  # (position, name)
    for m in lower.finditer(text):
        hits.append((m.start(), to_name[m.group(0).lower()]))
    for m in cased.finditer(text):
        hits.append((m.start(), to_name[m.group(0)]))
    for m in short.finditer(text):
        if _LIST_BEFORE.search(text[max(0, m.start() - 5):m.start()]) or _LIST_AFTER.match(text[m.end():m.end() + 5]):
            hits.append((m.start(), to_name[m.group(0)]))
    out = []
    for _, name in sorted(hits):
        if name not in out:
            out.append(name)
    return out[:50]


def split_skills(skills: List[str]):
    """(tech, other) by the dictionary's type field."""
    types = _skill_tables()[4]
    return ([s for s in skills if types.get(s) == "tech"], [s for s in skills if types.get(s) != "tech"])


# ------------------------------------------------------------------ salary

_SYM = r"₹|Rs\.?|INR|US\$|USD|\$|€|EUR|£|GBP|CAD|C\$|AUD|A\$|SGD|S\$|AED|CHF"
_AMT = r"\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?|\d{1,3}(?:[,.]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?"
_UNIT = r"k|thousand|lakhs?|lacs?|lpa|l\.p\.a\.?|l|crores?|cr|mn|m|million"
_SALARY = re.compile(
    rf"(?P<pre>{_SYM})?\s*(?P<a>{_AMT})\s*(?P<ua>{_UNIT})?(?![\w])"
    rf"(?:\s*(?:-|–|—|to|and|a|à|bis|tot)\s*(?P<pre2>{_SYM})?\s*(?P<b>{_AMT})\s*(?P<ub>{_UNIT})?(?![\w]))?"
    rf"(?:\s*,-)?(?:\s*\(?(?P<post>INR|USD|EUR|GBP|CAD|AUD|SGD|AED|CHF|euros?|rupees)\b\)?)?",
    re.I,
)
_CURRENCY = {"₹": "INR", "rs": "INR", "rs.": "INR", "inr": "INR", "$": "USD", "us$": "USD", "usd": "USD",
             "€": "EUR", "eur": "EUR", "£": "GBP", "gbp": "GBP", "cad": "CAD", "c$": "CAD", "aud": "AUD",
             "a$": "AUD", "sgd": "SGD", "s$": "SGD", "aed": "AED", "chf": "CHF", "euro": "EUR", "euros": "EUR",
             "rupees": "INR"}
_PAY_WORD = re.compile(r"salary|compensation|\bpay\b|pay\s*(?:range|scale|band)|\bctc\b|package|remuneration|stipend|"
                       r"\bwages?\b|\bearn|\bbase\b|\bote\b|per\s+(?:annum|year|month|hour)|hourly|\blpa\b|"
                       r"\bp\.?a\.?\b|annual|range\s+(?:for|of)|retribuzione|\bRAL\b|gehalt|salaris|salario|salaire|r[ée]mun[ée]ration|brutto", re.I)
_PERIOD = re.compile(r"\s*(?:brutto\s+|gross\s+)?(?:/|per|a|an|each|im|pro)?\s*(?:(?P<y>annum|annual(?:ly)?|year|yr|jahr|p\.?\s?a\b\.?)|(?P<m>month|mo\b|monthly|p\.?\s?m\b\.?)"
                     r"|(?P<h>hour|hr\b|hourly))", re.I)
_NOT_PAY_AFTER = re.compile(r"\s*(?:billion|bn\b|in\s+(?:revenue|funding|sales|assets)|revenue|funding|valuation|"
                            r"users|customers|employees|people|downloads|\+?\s*(?:years?|yrs?|months?)\b|%)", re.I)
_LAKH = {"l": 1e5, "lakh": 1e5, "lakhs": 1e5, "lac": 1e5, "lacs": 1e5, "lpa": 1e5, "l.p.a": 1e5, "l.p.a.": 1e5,
         "crore": 1e7, "crores": 1e7, "cr": 1e7}
_ANNUAL_BOUNDS = {"INR": (50_000, 1e8)}
_DEFAULT_BOUNDS = (5_000, 2_000_000)


def _amount(s: str) -> Optional[float]:
    if re.fullmatch(r"\d{1,3}(?:\.\d{3})+", s):  # "60.000" (European thousands)
        s = s.replace(".", "")
    try:
        return float(s.replace(",", ""))
    except ValueError:  # "102.675.00": separators too mixed to read
        return None


_MONEY_HINT = re.compile(r"[₹$€£]|\b(?:inr|usd|eur|gbp|cad|aud|sgd|aed|chf|rs|lpa|lakhs?|lacs?|crores?|euros?|rupees)\b", re.I)


def _salary(text: str) -> Optional[Dict]:
    if not _MONEY_HINT.search(text):  # the scan below looks at every number
        return None
    for m in _SALARY.finditer(text):
        sym = m.group("post") or m.group("pre") or m.group("pre2")  # "$224,000 (CAD)" is CAD
        ua, ub = (m.group("ua") or "").lower(), (m.group("ub") or "").lower()
        unit = ub or ua
        lakh_unit = unit in _LAKH
        if not sym and not lakh_unit:
            continue
        currency = _CURRENCY.get(sym.lower(), "USD") if sym else "INR"
        if lakh_unit and currency != "INR":
            continue
        if unit in ("m", "mn", "million") or _NOT_PAY_AFTER.match(text[m.end():m.end() + 25]):
            continue
        ctx = text[max(0, m.start() - 150):m.start()] + " " + text[m.end():m.end() + 40]
        if not lakh_unit and not _PAY_WORD.search(ctx):
            continue
        lo = _amount(m.group("a"))
        hi = _amount(m.group("b")) if m.group("b") else None
        if lo is None or (m.group("b") and hi is None):
            continue

        def scale(v, u):
            return v * (_LAKH.get(u) or (1000 if u in ("k", "thousand") else 1))

        lo = scale(lo, ua or ub)  # "12-18 LPA", "$120-150k": the one unit applies to both
        hi = scale(hi, ub or ua) if hi is not None else None
        p = _PERIOD.match(text[m.end():m.end() + 25])
        period = ("year" if p.group("y") else "month" if p.group("m") else "hour") if p else None
        if period is None and (lakh_unit or unit == "lpa"):
            period = "year"
        if period is None:  # unstated: only a clearly annual figure counts
            floor = 200_000 if currency == "INR" else 20_000
            if lo < floor:
                continue
            period = "year"
        if hi is not None and (hi < lo or hi > 5 * lo):
            continue
        if period == "hour":
            if not (3 <= lo <= (20_000 if currency == "INR" else 1_000)):
                continue
            out = {"salary_min": lo, "salary_max": hi}
        else:
            k = 12 if period == "month" else 1
            lo, hi = lo * k, hi * k if hi is not None else None
            lo_b, hi_b = _ANNUAL_BOUNDS.get(currency, _DEFAULT_BOUNDS)
            if not (lo_b <= lo <= hi_b) or (hi is not None and hi > hi_b):
                continue
            out = {"salary_min": lo, "salary_max": hi}
        out.update(currency=currency, salary_period=period)
        return {k: (int(v) if isinstance(v, float) and v.is_integer() else v) for k, v in out.items() if v is not None}
    return None


# ------------------------------------------------------------------ workplace, visa, education, type

# Not a bare "hybrid": "hybrid cloud", "Hybrid AD", "hybrid financial instruments" are not work arrangements.
_HYBRID = re.compile(r"\bhybrid[- ](?:work(?:ing)?|role|position|arrangement|schedule|policy|opportunity|basis|job|"
                     r"office|employee|model\s+of\s+work|work\s+model|working\s+model|setup\s+with)\b|\(hybrid\)|"
                     r"\b(?:is|be|are)\s+(?:a\s+)?hybrid\b(?!\s+(?:cloud|app|solution|platform|of))|#LI-Hybrid\b|"
                     r"\b(?:workplace|work\s+(?:type|model|mode|arrangement)|location\s+type)\s*:?\s*hybrid\b|[:|]\s*hybrid\b|"
                     r"\bhybrid\s+(?:in|at|from|out\s+of)\s+(?:the\s+|our\s+)?[A-Z]|"
                     r"\b(?:[1-4]|one|two|three|four)\s*(?:(?:-|–|to|or)\s*(?:[1-4]|two|three|four)\s*)?days?\s+"
                     r"(?:a\s+|per\s+|each\s+|of\s+the\s+)?(?:week\s+)?(?:in|at|from)\s+(?:the\s+|our\s+)?(?:\w+\s+){0,3}?"
                     r"(?:office|site|campus)\b",
                     re.I)
_REMOTE = re.compile(r"\b(?:fully|100%|completely|full[- ]time)\s+remote\b|\bremote[- ](?:first|only|friendly|role|"
                     r"position|job|opportunity|based|eligible)\b|\bremote[- ]work(?:ing)?\b(?!\s*:)|#LI-Remote\b|\bwork(?:ing)?\s+from\s+home\b|\bWFH\b|"
                     r"\bwork\s+from\s+anywhere\b|\(remote\)|^\s*remote\s*$|\bremote\s*\||\b(?:is|be)\s+(?:fully\s+)?remote\b|"
                     r"location\s*:?\s*remote\b|[:|]\s*remote\b(?!\s+(?:teams?|work(?:ing)?\s*:|access|monitoring|support))", re.I | re.M)
_NOT_REMOTE = re.compile(r"\b(?:not\s+(?:a\s+)?remote|no\s+remote|non[- ]remote)\b", re.I)
_ONSITE = re.compile(r"\bon[- ]?site\s+(?:role|position|job|work|only|requirement|basis)\b|\(on[- ]?site\)|"
                     r"\bwork(?:ing)?\s+from\s+(?:the\s+)?office\b|\bWFO\b|\bin-office\b|\boffice[- ]based\b|"
                     r"\b(?:5|five)\s+days\s+(?:a\s+week\s+)?(?:in|at|from)\s+(?:the\s+)?office\b|"
                     r"\b(?:location|workplace)\s*(?:type)?\s*:?\s*on[- ]?site\b", re.I)


def _workplace(title: str, location: str, text: str) -> Optional[str]:
    head = f"{title} | {location}"
    if re.search(r"\bhybrid\b", head, re.I) or _HYBRID.search(text):
        return "hybrid"
    if _NOT_REMOTE.search(text) or _ONSITE.search(text) or re.search(r"\bon[- ]?site\b", head, re.I):
        return "onsite"
    if re.search(r"\bremote\b|\bwfh\b|work from home", head, re.I) or _REMOTE.search(text):
        return "remote"
    return None


_VISA_NO = re.compile(
    r"\b(?:no|not|unable\s+to|cannot|can\s*not|can't|will\s+not|won't|do\s+not|does\s+not|don't|doesn't|"
    r"are\s+not\s+able\s+to|is\s+not\s+able\s+to|not\s+in\s+a\s+position\s+to)\s+(?:\S+\s+){0,3}sponsor"
    r"|\bwithout\s+(?:the\s+need\s+for\s+|requiring\s+|need\s+of\s+)?(?:\w+\s+){0,2}sponsorship"
    r"|\bsponsorship\s+(?:is\s+|will\s+)?(?:not|unavailable)"
    r"|\bnot\s+eligible\s+for\s+(?:\S+\s+){0,2}sponsorship", re.I)
_VISA_YES = re.compile(
    r"\b(?:visa|immigration|h-?1b|work\s+permit)\s+sponsorship\s+(?:is\s+|will\s+be\s+)?(?:available|offered|provided|possible)"
    r"|\b(?:we|will|can|do|does|are\s+able\s+to)\s+(?:\w+\s+)?sponsor\s+(?:a\s+|your\s+|the\s+)?(?:visa|h-?1b|work\s+permit|candidates)"
    r"|\bsponsorship\s+(?:is\s+)?(?:available|offered|provided)"
    r"|\b(?:offer|provide|including)\s+(?:visa\s+)?sponsorship", re.I)

# (level, any-case pattern, exact-case pattern for abbreviations), lowest level first:
# the first level found is the lowest the posting accepts.
_EDU = [
    ("none", re.compile(r"\bno\s+(?:formal\s+)?degree\s+(?:is\s+)?required\b|\bdegree\s+(?:is\s+)?not\s+required\b|"
                        r"\bhigh\s+school\s+(?:diploma|education|graduate)\b|\b(?:10th|12th)\s+(?:pass|standard|grade)\b", re.I),
     re.compile(r"\bGED\b|\bHSC\b")),
    ("associates", re.compile(r"\bassociate'?s?\s+degree\b|(?<!pg )(?<!post graduate )\bdiploma\b", re.I), re.compile(r"\bITI\b")),
    ("bachelors", re.compile(r"\bbachelor'?s?\b|\bundergraduate\s+degree\b|\b(?:any\s+)?graduate\s+degree\b|\bany\s+graduate\b|"
                             r"(?<!post )(?<!post-)\bgraduation\b|\b(?:four|4)[- ]year\s+(?:college\s+)?degree\b|"
                             r"\b(?:university|college|engineering)\s+degree\b|\bdegree\s+in\b", re.I),
     re.compile(r"\bB\.\s?(?:Tech|E|Sc|S|A|Com|Arch|Pharm|Des)\b\.?|\bB\.?Tech\b|\bBSc\b|\bBCA\b|\bBBA\b|\bBCom\b|"
                r"\b(?:BE|BS|BA)(?=\s*(?:/|\(|,|in\b|degree\b|or\b))")),
    ("masters", re.compile(r"\bmaster'?s\b(?!\s+(?:data|service|agreement|class))|\bmasters?\s+(?:degree|of|in)\b|"
                           r"\bpost[- ]?graduat", re.I),
     re.compile(r"\bM\.\s?(?:Tech|E|Sc|S|A|Com|Phil|Des|Pharm)\b\.?|\bM\.?Tech\b|\bMSc\b|\bMBA\b|\bMCA\b|"
                r"\bMS(?=\s*(?:/|\(|,|in\b|degree\b|or\b))")),
    ("phd", re.compile(r"\bph\.?\s?d\b|\bdoctorate\b|\bdoctoral\s+degree\b", re.I), None),
]

_ETYPE_LABEL = re.compile(r"\b(?:employment|job|position|contract|work|role)\s*type\s*[:\-]?\s*([A-Za-z][A-Za-z \-]{2,25})", re.I)
_ETYPE_TITLE = [
    ("internship", re.compile(r"\bintern(?:ship)?s?\b", re.I)),
    ("contract", re.compile(r"\bcontract(?:or|ual)?\b|\bfreelance\b|\bfixed[- ]term\b|\bC2H\b", re.I)),
    ("temporary", re.compile(r"\btemp(?:orary)?\b|\bseasonal\b", re.I)),
    ("part_time", re.compile(r"\bpart[- ]time\b", re.I)),
    ("full_time", re.compile(r"\bfull[- ]time\b", re.I)),
]
_ETYPE_TEXT = [  # the most specific cue wins
    ("internship", re.compile(r"\binternship\s+(?:role|position|program|programme|opportunity|duration|period)\b|"
                              r"\b(?:this|the)\s+internship\b|\bstipend\b", re.I)),
    ("contract", re.compile(r"\bcontract(?:[- ]to[- ]hire|ual)?\s+(?:role|position|basis|job|assignment|opportunity|employee|"
                            r"engagement|of\s+\d+|for\s+\d+)\b|\bfixed[- ]term\s+(?:contract|role|position)\b|\bC2H\b|"
                            r"\bfreelance\s+(?:role|position|basis)\b|\(contract\)", re.I)),
    ("temporary", re.compile(r"\btemporary\s+(?:role|position|job|assignment|basis|employment|contract)\b|"
                             r"\bseasonal\s+(?:role|position|job)\b|\(temp(?:orary)?\)", re.I)),
    ("part_time", re.compile(r"\bpart[- ]time\s+(?:role|position|job|basis|employment|opportunity)\b|\(part[- ]time\)", re.I)),
    ("full_time", re.compile(r"\bfull[- ]time\s+(?:role|position|job|basis|employment|opportunity|permanent)\b|"
                             r"\(full[- ]time\)|\bpermanent\s+(?:role|position|job|full[- ]time)\b", re.I)),
]


def _map_etype(value: str, field: bool = True) -> Optional[str]:
    """A title or an ATS/label value; only a field value may say just "Permanent"/"Regular"/"Full"."""
    for key, rx in _ETYPE_TITLE:
        if rx.search(value):
            return key
    return "full_time" if field and re.search(r"\bpermanent\b|\bregular\b|^\s*full\b", value, re.I) else None


def _employment_type(title: str, text: str, listing: Optional[Dict]) -> Optional[str]:
    """The ATS's own field, then the title, then an "Employment type:" label, then JD cues."""
    for k, v in (listing or {}).items():
        if isinstance(v, str) and re.search(r"employ|commitment|time_?type|job_?type|worker|contract|schedule", k, re.I):
            if _map_etype(v):
                return _map_etype(v)
    if _map_etype(title, field=False):
        return _map_etype(title, field=False)
    m = _ETYPE_LABEL.search(text)
    if m and _map_etype(m.group(1)):
        return _map_etype(m.group(1))
    for key, rx in _ETYPE_TEXT:
        if rx.search(text):
            return key
    return None


def extract(title: str, text: str, location: Optional[str] = None, listing: Optional[Dict] = None) -> Dict:
    title, location = title or "", location or ""
    text = (text or "")[:_TEXT_CAP]
    if "&lt;" in text or "&gt;" in text or "<" in text:  # Greenhouse-style escaped HTML
        text = _TAGS.sub(" ", html.unescape(html.unescape(text)))
    m = _OTHER_JOBS.search(text, 300)
    if m:
        text = text[:m.start()]
    out: Dict = {"v": 1}
    yoe = _yoe(text)
    if yoe:
        out["yoe_min"], out["yoe_max"] = yoe
    out["seniority"] = _seniority(title, yoe[0] if yoe else None)
    out["skills"] = _skills_in(f"{title}\n{text}")
    out.update(_salary(text) or {})
    out["workplace"] = _workplace(title, location, text)
    if "sponsor" in text.lower():
        out["visa_sponsorship"] = False if _VISA_NO.search(text) else True if _VISA_YES.search(text) else None
    for level, any_case, exact in _EDU:
        if any_case.search(text) or (exact and exact.search(text)):
            out["education"] = level
            break
    out["employment_type"] = _employment_type(title, text, listing)
    return {k: v for k, v in out.items() if v is not None and v != []}


def promote(meta: Dict, rules: Dict) -> Dict:
    """
    meta["rules"] = rules, and fills the top-level yoe_min/yoe_max (integers, as the
    API requires) and tech_stack/required_skills from it - only when the AI left
    both of a pair empty. An AI value is never overwritten.
    """
    meta["rules"] = rules
    if meta.get("yoe_min") is None and meta.get("yoe_max") is None:
        if rules.get("yoe_min") is not None:
            meta["yoe_min"] = int(math.floor(rules["yoe_min"]))
        if rules.get("yoe_max") is not None:
            meta["yoe_max"] = int(math.ceil(rules["yoe_max"]))
    if not meta.get("tech_stack") and not meta.get("required_skills"):
        tech, other = split_skills(rules.get("skills") or [])
        if tech:
            meta["tech_stack"] = tech
        if other:
            meta["required_skills"] = other
    return meta
