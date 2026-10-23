"""
Plain JD text -> Markdown for display (the web app renders cleaned_description, else
raw_description, with react-markdown, where single line breaks collapse into one
paragraph). Deterministic and idempotent: to_markdown(to_markdown(t)) == to_markdown(t).

Input is what the fetch tiers store: one block per line, `- ` list items and `### `
headings where the source HTML had <li>/<h1-6> (jd_fetcher.html_fragment_to_text,
sources/detail/_text.mjs). Older rows without markers get headings from the section
vocabulary below, title-case lines ending in ':' and short ALL-CAPS lines. Text with no
line breaks at all (Workday's JSON-LD) is split only at known section headings.
"""
import html as html_lib
import re

# Section titles JDs use, compared lowercased with a trailing ':' dropped.
SECTIONS = {
    "about the role", "about the job", "about the team", "about the position", "about the opportunity",
    "about us", "about you", "about the company", "who we are", "the opportunity", "the role",
    "role overview", "position overview", "job description", "job summary", "position summary",
    "overview", "summary", "description", "role description", "the team",
    "responsibilities", "key responsibilities", "your responsibilities", "main responsibilities",
    "job responsibilities", "roles and responsibilities", "roles & responsibilities", "duties",
    "key duties", "what you'll do", "what you will do", "what you’ll do", "what you will achieve",
    "what you'll be doing", "what you will be doing", "your role", "your impact", "a day in the life",
    "requirements", "job requirements", "key requirements", "qualifications", "basic qualifications",
    "minimum qualifications", "preferred qualifications", "required qualifications",
    "desired qualifications", "skills", "required skills", "key skills", "skills and experience",
    "skills & experience", "experience", "education", "must have", "must haves", "must-have",
    "nice to have", "nice to haves", "nice-to-have", "good to have", "bonus points", "preferred",
    "what we're looking for", "what we are looking for", "what we’re looking for",
    "what you'll bring", "what you will bring", "what you bring", "what you’ll bring", "who you are",
    "you have", "you are", "about your skills", "here's what you need", "here is what you need",
    "benefits", "perks", "perks and benefits", "perks & benefits", "what we offer", "we offer",
    "why join us", "why us", "why you'll love working here", "compensation", "salary",
    "compensation and benefits", "pay", "location", "work location", "additional information",
    "additional details", "equal opportunity", "equal opportunity employer", "eeo statement",
    "how to apply", "application process", "hiring process", "our values", "our culture",
}
def _title(s: str) -> str:
    return " ".join(w[:1].upper() + w[1:] for w in s.split())  # str.title() would give "You'Ll"


# Inline split for flat text: the same titles in Title Case or ALL CAPS, after a sentence
# end and before ':' or a capitalised word. One-word titles under 8 letters ("Skills",
# "Duties") are left out: too common mid-sentence.
_FLAT_TITLES = {f(s) for s in SECTIONS if len(s.split()) > 1 or len(s) > 7 for f in (_title, str.upper)}
_FLAT_HEAD = re.compile(
    r"(?:(?<=[.!?:;)])|^)\s*("
    + "|".join(re.escape(t) for t in sorted(_FLAT_TITLES, key=len, reverse=True))
    + r")(?::\s*|(?=\s+[A-Z]))"
)
_BULLET = re.compile(r"^\s*(?:[-*•●▪◦·‣–—]|\d{1,2}[.)])\s+(?=\S)")
_NUMBERED = re.compile(r"^\s*(\d{1,2})[.)]\s+")
_INLINE_GLYPH = re.compile(r"\s*[•●▪]\s*")
_LONE_GLYPH = re.compile(r"^(?:[-*•●▪◦·‣–—] ?)+$")  # "•", "- •", "• •": glyphs and nothing else
_RULE = re.compile(r"^\s*[-=_*]{3,}\s*$")
_HEAD_MARK = re.compile(r"^\s*#{2,6}\s+")  # the converters emit "### "; a lone "# LI-Hybrid" stays text
_BOLD_LINE = re.compile(r"^\*\*(.+?)\*\*:?$")
_END_SENTENCE = re.compile(r"[.!?;,]$")


def _is_heading(line: str) -> bool:
    words = line.split()
    if not words or len(line) > 70 or len(words) > 9 or _END_SENTENCE.search(line):
        return False
    bare = line.rstrip(":").strip().lower()
    if bare in SECTIONS:
        return True
    letters = [c for c in line if c.isalpha()]
    if len(letters) >= 4 and all(c.isupper() for c in letters) and len(words) <= 6:
        return True  # "RESPONSIBILITIES", "WHAT YOU WILL DO"
    if line.endswith(":"):
        caps = sum(w[0].isupper() for w in words if w[0].isalpha())
        return caps >= max(1, (len(words) + 1) // 2)  # "Key Skills:" yes, "In this role, you will:" no
    return False


# "WHO ARE WE LOOKING FOR?", "WHAT YOU WILL BRING:" — two or more capitalised words.
_FLAT_CAPS_HEAD = re.compile(r"(?:(?<=[.!?:;)])|^)\s*([A-Z][A-Z'’&/-]+(?: [A-Z][A-Z'’&/-]*){1,7}[?:])\s+(?=[A-Z])")


def _titleish(line: str) -> bool:
    words = line.rstrip(":").split()
    if not 1 <= len(words) <= 6 or len(line) > 60 or _END_SENTENCE.search(line):
        return False
    alpha = [w for w in words if w[0].isalpha()]
    return bool(alpha) and sum(w[0].isupper() for w in alpha) >= (len(alpha) * 2 + 2) // 3


def _split_flat(text: str) -> str:
    """One-paragraph text: break before known section titles and inline bullet glyphs."""
    text = _FLAT_HEAD.sub(lambda m: "\n### " + m.group(1) + "\n", text)
    text = _FLAT_CAPS_HEAD.sub(lambda m: "\n### " + m.group(1).rstrip(":") + "\n", text).lstrip("\n")
    # " - Candidate should ... - Should have ..." — three or more dashes before a capital read as a list.
    # Not in the first 150 chars: a title like "Front Line Manager - BCM - Leasing" is not a list.
    head, tail = text[:150], text[150:]
    if len(re.findall(r" [-–] (?=[A-Z])", tail)) >= 3:
        text = head + re.sub(r" [-–] (?=[A-Z])", "\n- ", tail)
    return text


def to_markdown(text):
    if not text:
        return text
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    if "\n" not in text.strip() and len(text) > 400:
        text = _split_flat(text)
    # Inline bullet glyphs ("Business•Revenue generation •Gold loans"): two or more on a line make a list.
    text = "\n".join(
        _INLINE_GLYPH.sub("\n- ", ln) if len(_INLINE_GLYPH.findall(ln.lstrip(" •●▪"))) >= 2 else ln
        for ln in text.split("\n"))

    blocks = []  # (kind, text): kind in head | item | para | gap
    glyph = ""  # a bullet glyph alone on its line marks the next line as the item
    for raw in text.split("\n"):
        line = (glyph + re.sub(r"\s+", " ", raw)).strip()
        glyph = ""
        if _LONE_GLYPH.match(line):
            glyph = "- "
            continue
        if not line or _RULE.match(line):
            blocks.append(("gap", ""))
            continue
        if _HEAD_MARK.match(line):
            head = _HEAD_MARK.sub("", line).strip().rstrip(":").strip()
            blocks.append(("head", head) if head else ("gap", ""))
            continue
        bold = _BOLD_LINE.match(line)
        if bold and _is_heading(bold.group(1) + ":"):
            blocks.append(("head", bold.group(1).strip().rstrip(":")))
            continue
        if _BULLET.match(line):
            num = _NUMBERED.match(line)
            body = _BULLET.sub("", line)
            blocks.append(("item", (f"{num.group(1)}. " if num else "- ") + body))
            continue
        if _is_heading(line):
            blocks.append(("head", line.rstrip(":").strip()))
            continue
        # A soft-wrapped sentence continues on the next line in lowercase: join it.
        if blocks and blocks[-1][0] == "para" and line[0].islower() and not _END_SENTENCE.search(blocks[-1][1]):
            blocks[-1] = ("para", blocks[-1][1] + " " + line)
            continue
        blocks.append(("para", line))

    blocks = [b for b in blocks if b[0] != "gap"]
    for i, (kind, body) in enumerate(blocks):
        nxt = blocks[i + 1][0] if i + 1 < len(blocks) else None
        # A short title-case line that opens a list is that list's heading ("General Profile").
        if kind == "para" and nxt == "item" and _titleish(body):
            blocks[i] = ("head", body.rstrip(":"))
    # A heading straight after another ("Job Description" then "Key Responsibilities") titles
    # nothing: keep its words as a plain line.
    blocks = [("para", b[1]) if b[0] == "head" and i + 1 < len(blocks) and blocks[i + 1][0] == "head" else b
              for i, b in enumerate(blocks)]

    out = []
    for i, (kind, body) in enumerate(blocks):
        if kind == "gap":
            continue
        if kind == "head":
            body = body.strip().rstrip(":").strip()
        body = _escape(body)
        if kind == "head":
            # A heading with nothing after it is just a closing line.
            if not any(k != "gap" for k, _ in blocks[i + 1:]):
                out += ["", body]
            else:
                out += ["", "### " + body, ""]
        elif kind == "item":
            if out and out[-1] != "" and not _BULLET.match(out[-1]):
                out.append("")
            out.append(body)
        else:
            if out and out[-1] != "":
                out.append("")
            out.append(body)
    md = "\n".join(out)
    return re.sub(r"\n{3,}", "\n\n", md).strip()


def _escape(s: str) -> str:
    """Keep text literal: no raw HTML, block quotes or accidental headings."""
    s = s.replace("<", "&lt;")
    if s.startswith(">"):
        s = "\\" + s
    if re.match(r"#{1,6}\s", s):
        s = "\\" + s
    return s


# ---------------------------------------------------------------------------
# HTML -> text with Markdown markers (`- ` items, `### ` headings), shared by the fetch tiers.
_MEDIA_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.S | re.I)
_BLOCK_END_RE = re.compile(r"<br\s*/?>|</(?:p|li|div|h[1-6]|tr|ul|ol|section)\s*>", re.I)
# List items and headings keep a Markdown marker (fetcher/jd_markdown.py renders it).
_ITEM_START_RE = re.compile(r"<li\b[^>]*>", re.I)
_HEAD_START_RE = re.compile(r"<h[1-6]\b[^>]*>", re.I)
_TAG_RE = re.compile(r"<(?:[^>\"']|\"[^\"]*\"|'[^']*')+>")


def _norm(text: str) -> str:
    text = re.sub(r"[ \t\r\f\v\xa0]+", " ", text)
    return re.sub(r" ?\n[\n ]*", "\n", text).strip()


def html_fragment_to_text(fragment: str) -> str:
    """Markup (possibly entity-escaped, e.g. Greenhouse's `&lt;p&gt;`) -> plain text, uncapped."""
    s = fragment or ""
    for _ in range(2):  # 1st pass reveals escaped tags, 2nd strips them and decodes text entities
        s = _MEDIA_RE.sub(" ", s)
        s = _HEAD_START_RE.sub("\n### ", _ITEM_START_RE.sub("\n- ", s))
        s = html_lib.unescape(_TAG_RE.sub(" ", _BLOCK_END_RE.sub("\n", s)))
    return _norm(s)


_ESCAPED = re.compile(r"&lt;/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^&]{0,300})?/?&gt;|</?(?:p|div|span|li|ul|ol|br|strong|em|h[1-6]|table|tr|td)\b[^>]*>", re.I)

_ENTITY = re.compile(r"&(?:[a-zA-Z]{2,8}|#\d{2,6}|#x[0-9a-fA-F]{2,5});")


def repair(text):
    """Stored text -> display Markdown: decode escaped/leftover HTML first, then to_markdown. Idempotent."""
    if not text:
        return text
    if _ESCAPED.search(text):
        text = html_fragment_to_text(text)
    elif _ENTITY.search(text):
        text = html_lib.unescape(text)  # "&amp;" / "&#39;" left in plain text
    text = _INVISIBLE.sub("", text)
    return _EMPTY_HEADING.sub("", to_markdown(text)).strip()


# Zero-width / grapheme-joiner characters some ATS editors leave as spacer paragraphs (Wipro's "### \u034f"),
# and the empty headings they leave behind.
_INVISIBLE = re.compile("[\u034f\u200b-\u200d\u2060\ufeff]")
_EMPTY_HEADING = re.compile(r"^#{1,6}[ \t]*\n+", re.M)


def is_flat(md: str) -> bool:
    """Still one big paragraph after repair(): fewer than max(3, chars/600) line breaks. The one place for this rule."""
    return bool(md) and md.count("\n") < max(3, len(md) / 600)


_HINT_KINDS = ("heading", "bullet", "para")


def apply_format_hints(md: str, hints) -> str:
    """Insert line breaks where the model said lines start. Pure insertion: only whitespace,
    "- " and "### " are added, so the wording cannot change. Hints are matched exactly, in
    order; unmatched, mid-word, or already-at-line-start hints are skipped."""
    if not md or not isinstance(hints, list):
        return md
    out, pos, last = [], 0, 0  # pos: search cursor; last: md[:last] already copied to out
    for h in hints:
        at = h.get("at") if isinstance(h, dict) else None
        kind = h.get("kind") if isinstance(h, dict) else None
        if not isinstance(at, str) or kind not in _HINT_KINDS or not at.strip():
            continue
        i = md.find(at, pos)
        while i != -1 and ((i > 0 and md[i - 1].isalnum() and at[0].isalnum())
                           or (i + len(at) < len(md) and md[i + len(at)].isalnum() and at[-1].isalnum())):
            i = md.find(at, i + 1)
        if i <= 0 or i < last:
            continue
        pos = i + len(at)
        if md[i - 1] == "\n":
            continue  # already starts a line
        rest = md[pos:]
        if kind == "heading":
            ends = not rest.strip() or at.rstrip().endswith(":") or re.match(r"\s+(?:[A-Z0-9]|[-•●▪*] )", rest)
            if len(at.split()) > 8 or not ends:
                kind = "para"
        if kind == "heading":
            out += [md[last:i].rstrip(" \t"), "\n\n### ", at, "" if rest.startswith("\n") or not rest.strip() else "\n\n"]
            last = pos
            while last < len(md) and md[last] in " \t":
                last += 1
        else:
            out += [md[last:i].rstrip(" \t"), "\n- " if kind == "bullet" else "\n\n"]
            last = i
    out.append(md[last:])
    return "".join(out)
