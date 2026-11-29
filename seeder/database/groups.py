"""
database/groups.py — one listing for a job an employer posts once per location.

group_id = sha1(company | title without its location words | description text), so
"Key Account Manager - QR - Chandigarh" and "... - Jaipur" with the same description are one
listing with two locations. Each posting keeps its own row, URL and expiry; the API shows one
result per group_id, and enrichment runs once per group.

Never grouped (group_id None = a group of one): no description, a description that failed the
quality check, or text shared by postings with *different* role titles (company boilerplate such
as Wipro's "Wipro Limited (NYSE: WIT ..." intro), which would merge unrelated jobs.
"""
import hashlib
import re
from typing import Iterable, Optional

from database.geo import classify_location

_SPLIT = re.compile(r"\s*[-_|,/()]+\s*")


def title_key(title: Optional[str]) -> str:
    """The title without the parts the India gate reads as a place."""
    parts = _SPLIT.split((title or "").lower())
    return " ".join(p for p in parts if p and classify_location(p)[0] not in ("india", "foreign")).strip()


def text_key(text: Optional[str]) -> str:
    return hashlib.md5(re.sub(r"\s+", " ", (text or "").lower()).strip().encode()).hexdigest()


def group_id(company: Optional[str], title: Optional[str], text: Optional[str]) -> Optional[str]:
    if not text or not company:
        return None
    key = f"{company.strip().lower()}|{title_key(title)}|{text_key(text)}"
    return hashlib.sha1(key.encode()).hexdigest()


def boilerplate_texts(rows: Iterable[dict], min_titles: int = 5) -> set:
    """(company, text_key) pairs whose text appears under min_titles+ different role titles."""
    titles = {}
    for r in rows:
        if r.get("text"):
            titles.setdefault((r.get("company"), text_key(r["text"])), set()).add(title_key(r.get("title")))
    return {k for k, t in titles.items() if len(t) >= min_titles}


def assign_groups(rows: list, min_titles: int = 5) -> list:
    """Sets r["group_id"] on every row (None for rows that must not be grouped)."""
    boiler = boilerplate_texts(rows, min_titles)
    for r in rows:
        ok = r.get("text") and r.get("quality", "ok") == "ok"
        k = (r.get("company"), text_key(r.get("text")))
        r["group_id"] = group_id(r.get("company"), r.get("title"), r.get("text")) if ok and k not in boiler else None
    return rows


if __name__ == "__main__":
    jd = "Build backend services in Java. " * 20
    rows = [
        {"company": "Paytm", "title": "Key Account Manager - QR - Chandigarh", "text": jd, "quality": "ok"},
        {"company": "Paytm", "title": "Key Account Manager - QR - Jaipur", "text": jd, "quality": "ok"},
        {"company": "Paytm", "title": "Area Sales Manager - QR - Jaipur", "text": jd + "x", "quality": "ok"},
        {"company": "Bank", "title": "Personal Banker-Inbound_Branch Banking-Service_Mumbai", "text": jd, "quality": "ok"},
        {"company": "Bank", "title": "Personal Banker-Inbound_Branch Banking-Service_Delhi", "text": jd, "quality": "ok"},
        {"company": "Acme", "title": "Engineer", "text": jd, "quality": "too_short"},
    ] + [{"company": "Wipro", "title": f"Role {i}", "text": "Wipro Limited (NYSE: WIT) intro", "quality": "ok"} for i in range(6)]
    g = [r["group_id"] for r in assign_groups(rows)]
    assert g[0] and g[0] == g[1], "same role in two cities is one group"
    assert g[2] != g[0], "different description is a different group"
    assert g[3] and g[3] == g[4], "location suffix after underscores is ignored"
    assert g[3] != g[0], "group is per company"
    assert g[5] is None, "failed-quality text is never grouped"
    assert all(x is None for x in g[6:]), "boilerplate shared by different titles is never grouped"
    print("groups self-check ok")
