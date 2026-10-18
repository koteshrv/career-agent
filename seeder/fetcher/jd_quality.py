"""
Is this stored/fetched text actually a job description?

    assess(text, title='', company='') -> {"ok": bool, "reason": str|None, "closed": bool, "chars": int}

Plain regex heuristics, tuned on final_seeder.db (195k rows) and the manual JD review.
Precision over recall: a page is only rejected when a junk marker matches AND the text
carries no real JD content (fewer than 2 duty/requirement signals, 3 under ~1,500
chars where two are cheap to trip by accident), except for markers that are
unambiguous on their own (placeholders, closed notices, escaped HTML, the 4,000-char cap).

Reasons: empty, closed_posting (closed=True), placeholder, metadata_only, error_page, loading_shell,
apply_form, listing_page, banner_only, nav_only, boilerplate_only, teaser, too_short, escaped_html,
truncated_cap. (The fetcher adds `redirected` for a posting URL that lands on a listing;
export_bad_jds adds never_fetched, fetch_failed and empty_metadata.)
"""
import html
import re

CAP = 4000  # providers/_html-to-text.mjs DESCRIPTION_CAP: text of exactly this length was cut


# Words/phrases that real JDs carry. Each pattern counts once.
_SIGNALS = [re.compile(p) for p in (
    r"responsibilit|\bduties\b|what you(?:'|’)?ll (?:do|be doing)|what you will (?:do|be doing)|key (?:tasks|accountabilities)",
    r"\bin this role\b|role overview|job summary|about (?:the|this) (?:role|job|position|opportunity)|your (?:role|mission|impact)\b",
    r"requirements?\b|qualifications?\b|eligibility",
    r"what (?:you(?:'|’)?ll|you will) (?:bring|need)|who you are|what we(?:'|’)?re looking for|what we are looking for|must[- ]haves?\b|nice[- ]to[- ]haves?\b|\bpreferred\b",
    r"\d+\s?\+?\s?(?:-|–|to)\s?\d+\s?(?:years|yrs)|\d+\s?\+\s?(?:years|yrs)|years of (?:\w+ ){0,3}experience|\bexperience (?:in|with)\b",
    r"\bbachelor|\bmaster(?:'|’)?s\b|\bdegree\b|\bb\.?\s?tech\b|\bmba\b|\bgraduat",
    r"\byou will\b|\byou(?:'|’)ll\b|\bwe are (?:looking|seeking)\b|\bwe(?:'|’)re (?:looking|seeking)\b|\bis (?:looking|seeking) for\b",
    r"knowledge of|ability to|proficien|familiar(?:ity)? with|understanding of|hands-on|expertise in",
    r"\b(?:develop|design|manage|build|maintain|implement|collaborate|ensure|drive|lead|support)(?:s|ing)?\b.{0,60}\b(?:team|systems?|solutions?|customers?|clients?|stakeholders?|products?|processes|projects?)\b",
    r"responsible for|\bshould (?:be|have)\b|\bwill be (?:responsible|working|part of)|\bwork closely with",
    # a JD-ish heading followed by at least ~20 words of body
    r"(?:job description|role description|responsibilities|requirements|qualifications|about the role|role summary|job summary)\s*:?\s+(?:\S+\s+){20}",
    # non-English JD headings / words
    r"岗位职责|工作职责|职位描述|工作内容",
    r"职位要求|任职要求|任职资格|岗位要求",
    r"仕事内容|応募資格|必須(?:スキル|条件)|歓迎|담당업무|자격요건",
    r"\baufgaben\b|\bihr profil\b|deine aufgaben|das bringst du mit",
    r"anforderungen|qualifikation|berufserfahrung|kenntnisse",
    r"vos missions|votre profil|profil recherché",
    r"compétences|expérience",
    r"responsabilidades|funciones|responsable de|atribuições|o que esperamos",
    r"requisitos|experiencia|experiência|conocimientos|conhecimentos?",
    r"wymagania|obowiązki|doświadczenie",
    r"vereisten|werkzaamheden|ervaring|functieomschrijving",
    r"\brequisiti\b|esperienza|mansioni|responsabilità",  # not "requisition"
)]

_CLOSED = re.compile(
    r"no longer (?:available|accepting applications|open|active|posted|accepting)"
    r"|(?:position|job|role|vacancy|requisition) (?:has been|is already|was) (?:filled|closed)"
    r"|position has been filled"
    r"|you can(?:'|’)?t view this job|you cannot view this job|\bjob not found\b|(?:job|posting) may have been taken down"
    r"|(?:job|posting|position|vacancy) (?:has )?expired|this job has closed|job is closed|posting (?:is|has) closed"
    r"|applications? (?:for this (?:job|role|position) )?(?:are|is) (?:now )?closed"
    r"|该职位已下线|职位已关闭|esta posición ya está cubierta|ce poste est déjà pourvu|stelle ist (?:bereits )?besetzt"
    r"|nicht mehr verfügbar|vacature is gesloten|la oferta ya no está disponible|essa vaga já foi preenchida|ce poste a été pourvu"
    r"|questa posizione è stata coperta|deze vacature is (?:niet meer beschikbaar|vervuld)",
)

# Unambiguous "no description here" placeholders.
_PLACEHOLDER = re.compile(
    r"please enter job description|no job description at the moment"
    r"|^job description submit your application now$|^(?:apply ?)?apply ?back$|^(?:hiring )?powered by (?:pyjamahr|ripplehire)(?: careers at \w+)?$"
    r"|job description (?:job snapshot|share the opportunity)"  # Darwinbox empty "Job Description" block
    r"|job description\s*:?\s*(?:na|n/a|jd|tbd|-)\s*(?:$|qualifications)"
    r"|- 职位描述 -- 职位要求 --(?! *\S{20})"  # ByteDance empty template
    r"|description:\s*(?:area\(s\) of responsibility\s*\.?)?\s*apply now"  # SuccessFactors empty Description
)

_ERROR = re.compile(
    r"something went wrong|session has timed out|page you are looking for (?:doesn(?:'|’)?t|does not) exist"
    r"|page (?:was )?not found|\b(?:404|408|500|502|503)\b.{0,40}(?:error|not found|timeout)"
    r"|request timed? ?out|you do not have access to this page|access denied|service (?:interruption|unavailable)"
    r"|temporarily unavailable|is for employees\. please log in|not available in your (?:region|country)"
    r"|sign in with google|forgot password|an error (?:has )?occurred|rate limit exceeded|réservée aux employés",
)

_LOADING = re.compile(
    r"\bloading(?:\.\.\.|…| complete)|enable javascript|javascript is (?:required|disabled|not enabled)"
    r"|assistant type a message|ask me something|^skip to main content\.?$",
)

_FORM = re.compile(
    r"first name\s*\*?|last name\s*\*?|full name\s*\*|email(?: id| address)?\s*\*|phone(?: number)?\s*\*|mobile number\s*\*"
    r"|upload (?:your )?resume|resume/cv|drag (?:or|and) (?:upload|drop)|accepted file types|cover letter"
    r"|indicates a required field|submit application|autofill (?:my|with)|apply for this job",
)

_LISTING = re.compile(
    r"search filters clear all|filters clear filters|select country afghanistan albania|current openings at"
    r"|we have \d+ open (?:jobs|positions|roles)|showing \d+\s?(?:-|to)\s?\d+ of \d+|previous 1 2 3"
    r"|\d+ jobs? found|drop your r[ée]sum[ée] here to be considered|search jobs at \w+",
)

# Markers that only a search-results page carries, whatever else is on it.
_LISTING_STRONG = re.compile(
    r"these are our [\d,]+ (?:newest|most relevant)|[\d,]+ most relevant open jobs|search filters clear all"
    r"|select country afghanistan albania"
)

_BANNER = re.compile(
    r"\bcookies?\b|\bconsent\b|privacy (?:notice|preference)|accept all|beware of (?:recent )?(?:job (?:offer )?)?(?:scams|fraud)"
    r"|fraudulent job offers|important notice",
)

_NAV = re.compile(
    r"my applications|my profile|sign out|job categories|saved jobs|首页 所有职位|back to (?:roles|jobs)",
)

# A site menu rendered as text: many short items (often glued together,
# "InfrastructureConsultingCX"), no sentences and no JD section words. Persistent's
# job pages render only this when the Zwayam app has not loaded (1,126 chars that
# passed). Over final_seeder.db's 161k passing rows the rule rejects none.
_JD_CUES = re.compile(r"responsibilit|requirement|qualification|experience|skills|职位描述|职位要求|岗位职责|任职要求")
_SENTENCE = re.compile(r"[a-z]{2,}[.!?](?:\s|$)|[。；！？]")
_MENU_SPLIT = re.compile(r"\n|(?<=[a-z])(?=[A-Z])")  # a line break, or two items glued without one


def _menu_like(raw, p):
    if _JD_CUES.search(p) or len(_SENTENCE.findall(raw)) >= 3:
        return False
    items = [x for x in _MENU_SPLIT.split(raw) if x.strip()]
    short = sum(max(len(x.split()), len(_CJK.findall(x)) // 2) <= 4 for x in items)
    return len(items) >= 15 and short >= 0.75 * len(items)


_ESCAPED_TAG = re.compile(r"&lt;/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^&]{0,300})?/?&gt;")
_TAG = re.compile(r"<(?:[^>\"']|\"[^\"]*\"|'[^']*')+>")
_CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯]")


def _plain(text):
    t = text
    for _ in range(2 if ("&" in t or "<" in t) else 0):
        t = _TAG.sub(" ", html.unescape(t))
    return re.sub(r"\s+", " ", t).strip()


def signals(text, stop=99):
    """Distinct JD signal patterns in lowercased text, counting stops at `stop`."""
    n = 0
    for p in _SIGNALS:
        if p.search(text):
            n += 1
            if n >= stop:
                break
    return n


def _q(ok, reason=None, closed=False, chars=0):
    return {"ok": ok, "reason": reason, "closed": closed, "chars": chars}


def assess(text, title="", company=""):
    raw = text or ""
    chars = len(raw.strip())
    p = _plain(raw).lower()  # every pattern below is lowercase (re.I is ~5x slower here)
    if not re.search(r"\w", p):
        return _q(False, "empty", chars=chars)
    # CJK packs ~3x the content per character.
    n = len(p) + 2 * len(_CJK.findall(p))
    sig = signals(p, stop=3)
    # No real JD body around whatever junk matched. Under ~1,500 chars the floor
    # is 3: two signals are cheap to trip by accident (a "Full-time" line plus a
    # company blurb), which let marketing/nav-only pages through — 98 of them in
    # the 28k short rows that pass, e.g. SmartRecruiters pages whose only body is
    # "We're <company>. We are a digital product engineering company...".
    thin = sig < (3 if n < 1500 else 2)

    # A closed notice counts when it leads the page or the page carries little JD text around it.
    m = _CLOSED.search(p) if sig < 3 else _CLOSED.search(p[:450])
    if m and (sig < 3 or m.start() < 400):
        return _q(False, "closed_posting", closed=True, chars=chars)
    if n < 3000 and _PLACEHOLDER.search(p):
        return _q(False, "placeholder", chars=chars)
    if n < 1500 and (
        ("job info job identification" in p and not re.search(r"job description|responsibilit|qualification", p))
        or re.search(r"apply job description\s+location \S+(?: \S+)? function ", p)
    ):
        return _q(False, "metadata_only", chars=chars)  # Oracle HCM / TCS page with only the job-info fields
    if thin and n < 2000 and _ERROR.search(p):
        return _q(False, "error_page", chars=chars)
    if thin and n < 1000 and _LOADING.search(p):
        return _q(False, "loading_shell", chars=chars)
    if len(_FORM.findall(p)) >= 3 and _form_dominates(p):
        return _q(False, "apply_form", chars=chars)
    if _LISTING_STRONG.search(p) or (_LISTING.search(p) and (thin or _many_cards(p))):
        return _q(False, "listing_page", chars=chars)
    if thin and (n < 1500 or p.count("cookie") >= 5) and _BANNER.search(p):
        return _q(False, "banner_only", chars=chars)
    if thin and n < 1500 and _NAV.search(p):
        return _q(False, "nav_only", chars=chars)
    if _menu_like(raw, p):
        return _q(False, "nav_only", chars=chars)
    if thin and n < 1500 and "equal opportunit" in p:
        return _q(False, "boilerplate_only", chars=chars)  # only the EEO statement
    if n < 120 or (n < 300 and thin):
        return _q(False, "too_short", chars=chars)
    if n < 600 and re.search(r"(?:\.\.\.|…)\s*$", p):
        return _q(False, "teaser", chars=chars)
    if _ESCAPED_TAG.search(raw):
        return _q(False, "escaped_html", chars=chars)
    if len(raw) == CAP:
        return _q(False, "truncated_cap", chars=chars)
    return _q(True, chars=chars)


def _form_dominates(p):
    """The form starts near the top and little non-form text follows or precedes it."""
    m = _FORM.search(p)
    head = p[: m.start()]
    return len(head) < 600 and signals(head, 2) < 2 and signals(p[m.start():], 3) < 3


def _many_cards(p):
    """Repeated job-card lines ("Experience : 7 - 12 Years Location :") = a results list."""
    return len(re.findall(r"experience\s*:\s*\d+\s*-\s*\d+ years location", p)) >= 3
