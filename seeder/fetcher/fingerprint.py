"""
Job fingerprint: the one rule every CareerAgent component uses to decide that
two postings are the same job. Standard library only, so scripts can import it
without the fetcher's HTTP dependencies.

    fingerprint = sha256_hex(canonical_url)

canonical_url, applied to the raw string (nothing is percent-decoded or
re-encoded, so every language produces the same bytes):
  1. trim whitespace;
  2. lowercase the scheme and authority (everything before the path);
  3. drop trailing "/" from the path;
  4. query: drop parameters whose key is utm_* or one of TRACKING_KEYS
     (case-insensitive); keep the rest, raw and in order, including keys
     with no value;
  5. fragment: keep it only if it contains "/" (a client-side route such as
     "#detail/job/123"); drop plain anchors such as "#apply".

The title is not part of the fingerprint: a retitled posting is the same job.
The same rule lives in career-agent-api (src/app.ts) and career-agent
(backend/services/jd_fetcher.py); tests/fingerprint-vectors.json is shared by
all three and must stay identical across the repos.
"""
import hashlib
import re

TRACKING_KEYS = frozenset({"gh_src", "source", "ref", "refid", "trackingid"})
_ORIGIN_RE = re.compile(r"^([A-Za-z][A-Za-z0-9+.\-]*://[^/]*)(.*)$", re.DOTALL)


def _is_tracking(key: str) -> bool:
    k = key.lower()
    return k.startswith("utm_") or k in TRACKING_KEYS


def canonicalize_url(url: str) -> str:
    s = (url or "").strip()
    if not s:
        return ""
    s, _, fragment = s.partition("#")
    s, _, query = s.partition("?")
    m = _ORIGIN_RE.match(s)
    origin, path = (m.group(1).lower(), m.group(2)) if m else ("", s)
    out = origin + path.rstrip("/")
    kept = [p for p in query.split("&") if p and not _is_tracking(p.split("=", 1)[0])]
    if kept:
        out += "?" + "&".join(kept)
    if "/" in fragment:
        out += "#" + fragment
    return out


def compute_job_fingerprint(url: str) -> str:
    return hashlib.sha256(canonicalize_url(url).encode("utf-8")).hexdigest()
