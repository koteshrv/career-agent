"""
Is this stored/fetched text actually a job description?

    assess(text, title='', company='') -> {"ok": bool, "reason": str|None, "closed": bool, "chars": int}

Plain regex heuristics, tuned on final_seeder.db (195k rows) and the manual JD review.
Precision over recall: a page is only rejected when a junk marker matches AND the text
carries no real JD content (fewer than 2 duty/requirement signals, 3 under ~1,500
chars where two are cheap to trip by accident), except for markers that are
unambiguous on their own (placeholders, closed notices, escaped HTML, the 4,000-char cap).
The cue words, junk markers and thresholds are config/jd_quality.json (fetcher/config.py:
$SEEDER_CONFIG_DIR overrides, read once per process); numeric code defaults below.

Reasons: empty, closed_posting (closed=True), placeholder, metadata_only, error_page, loading_shell,
apply_form, listing_page, banner_only, nav_only, boilerplate_only, teaser, too_short, escaped_html,
truncated_cap. (The fetcher adds `redirected` for a posting URL that lands on a listing;
export_bad_jds adds never_fetched, fetch_failed and empty_metadata.)
"""
import html
import re

from fetcher.config import load as _load_config

_CFG = _load_config("jd_quality.json")
T = {
    "cap": 4000, "cjk_weight": 2, "thin_floor_short": 3, "thin_floor_long": 2, "thin_short_chars": 1500,
    "closed_signals": 3, "closed_lead_chars": 450, "closed_lead_start": 400, "placeholder_max": 3000,
    "metadata_max": 1500, "error_max": 2000, "loading_max": 1000, "form_markers": 3, "form_head_max": 600,
    "banner_max": 1500, "banner_cookies": 5, "nav_max": 1500, "boilerplate_max": 1500, "too_short": 120,
    "too_short_thin": 300, "teaser_max": 600, "job_cards": 3, "menu_min_items": 15, "menu_short_ratio": 0.75,
    "menu_short_words": 4, "menu_min_sentences": 3,
    **_CFG.get("thresholds", {}),
}
CAP = int(T["cap"])  # providers/_html-to-text.mjs DESCRIPTION_CAP: text of exactly this length was cut


def _pattern(name):
    """config patterns[name], alternatives joined; a missing/empty list never matches."""
    return re.compile("|".join(_CFG["patterns"].get(name) or []) or r"(?!)")


# Words/phrases that real JDs carry. Each pattern counts once.
_SIGNALS = [re.compile(p) for p in _CFG["signals"]]
_CLOSED = _pattern("closed")
_PLACEHOLDER = _pattern("placeholder")  # unambiguous "no description here" placeholders
_ERROR = _pattern("error")
_LOADING = _pattern("loading")
_FORM = _pattern("form")
_LISTING = _pattern("listing")
_LISTING_STRONG = _pattern("listing_strong")  # markers only a search-results page carries
_BANNER = _pattern("banner")
_NAV = _pattern("nav")
_METADATA = _pattern("metadata_only")  # Oracle HCM job-info fields ...
_METADATA_UNLESS = _pattern("metadata_only_unless")  # ... unless a JD heading is there too
_METADATA_ALONE = _pattern("metadata_only_alone")  # TCS page with only the job-info fields
_BOILERPLATE = _pattern("boilerplate")
_TEASER_END = _pattern("teaser_end")
_JOB_CARD = _pattern("job_card")

# A site menu rendered as text: many short items (often glued together,
# "InfrastructureConsultingCX"), no sentences and no JD section words. Persistent's
# job pages render only this when the Zwayam app has not loaded (1,126 chars that
# passed). Over final_seeder.db's 161k passing rows the rule rejects none.
_JD_CUES = _pattern("jd_cues")
_SENTENCE = re.compile(r"[a-z]{2,}[.!?](?:\s|$)|[。；！？]")
_MENU_SPLIT = re.compile(r"\n|(?<=[a-z])(?=[A-Z])")  # a line break, or two items glued without one


def _menu_like(raw, p):
    if _JD_CUES.search(p) or len(_SENTENCE.findall(raw)) >= T["menu_min_sentences"]:
        return False
    items = [x for x in _MENU_SPLIT.split(raw) if x.strip()]
    short = sum(max(len(x.split()), len(_CJK.findall(x)) // 2) <= T["menu_short_words"] for x in items)
    return len(items) >= T["menu_min_items"] and short >= T["menu_short_ratio"] * len(items)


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
    n = len(p) + T["cjk_weight"] * len(_CJK.findall(p))
    sig = signals(p, stop=3)
    # No real JD body around whatever junk matched. Under ~1,500 chars the floor
    # is 3: two signals are cheap to trip by accident (a "Full-time" line plus a
    # company blurb), which let marketing/nav-only pages through — 98 of them in
    # the 28k short rows that pass, e.g. SmartRecruiters pages whose only body is
    # "We're <company>. We are a digital product engineering company...".
    thin = sig < (T["thin_floor_short"] if n < T["thin_short_chars"] else T["thin_floor_long"])

    # A closed notice counts when it leads the page or the page carries little JD text around it.
    cs = T["closed_signals"]
    m = _CLOSED.search(p) if sig < cs else _CLOSED.search(p[: int(T["closed_lead_chars"])])
    if m and (sig < cs or m.start() < T["closed_lead_start"]):
        return _q(False, "closed_posting", closed=True, chars=chars)
    if n < T["placeholder_max"] and _PLACEHOLDER.search(p):
        return _q(False, "placeholder", chars=chars)
    if n < T["metadata_max"] and (
        (_METADATA.search(p) and not _METADATA_UNLESS.search(p)) or _METADATA_ALONE.search(p)
    ):
        return _q(False, "metadata_only", chars=chars)  # Oracle HCM / TCS page with only the job-info fields
    if thin and n < T["error_max"] and _ERROR.search(p):
        return _q(False, "error_page", chars=chars)
    if thin and n < T["loading_max"] and _LOADING.search(p):
        return _q(False, "loading_shell", chars=chars)
    if len(_FORM.findall(p)) >= T["form_markers"] and _form_dominates(p):
        return _q(False, "apply_form", chars=chars)
    if _LISTING_STRONG.search(p) or (_LISTING.search(p) and (thin or _many_cards(p))):
        return _q(False, "listing_page", chars=chars)
    if thin and (n < T["banner_max"] or p.count("cookie") >= T["banner_cookies"]) and _BANNER.search(p):
        return _q(False, "banner_only", chars=chars)
    if thin and n < T["nav_max"] and _NAV.search(p):
        return _q(False, "nav_only", chars=chars)
    if _menu_like(raw, p):
        return _q(False, "nav_only", chars=chars)
    if thin and n < T["boilerplate_max"] and _BOILERPLATE.search(p):
        return _q(False, "boilerplate_only", chars=chars)  # only the EEO statement
    if n < T["too_short"] or (n < T["too_short_thin"] and thin):
        return _q(False, "too_short", chars=chars)
    if n < T["teaser_max"] and _TEASER_END.search(p):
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
    return len(head) < T["form_head_max"] and signals(head, 2) < 2 and signals(p[m.start():], 3) < 3


def _many_cards(p):
    """Repeated job-card lines ("Experience : 7 - 12 Years Location :") = a results list."""
    return len(_JOB_CARD.findall(p)) >= T["job_cards"]
