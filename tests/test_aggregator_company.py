"""An aggregator board returns the real employer per row; the entry name is only a fallback."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import re

SRC = os.path.join(os.path.dirname(__file__), "..", "backend", "services", "universal_api.py")


def test_row_company_wins_over_the_entry_name():
    src = open(SRC).read()
    # The mapping that builds jobs_list must prefer the row's own company.
    assert '"company": job.get("company") or company,' in src, (
        "universal_api must not overwrite an aggregator row's employer with the entry name"
    )


def test_entry_name_is_still_the_fallback():
    src = open(SRC).read()
    m = re.search(r'"company": job\.get\("company"\) or (\w+),', src)
    assert m and m.group(1) == "company", "a single-company ATS row still falls back to the entry"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(); print("ok", name)
