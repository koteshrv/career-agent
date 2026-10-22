import json
import re
from pathlib import Path

from database import pg
from extractor import ai_extractor as ax
from fetcher.jd_markdown import apply_format_hints, is_flat, repair

FLAT = json.loads((Path(__file__).parent / "fixtures" / "flat_jds.json").read_text(encoding="utf-8"))

# Hand-written, as the model is asked to return them (first words of a line, copied exactly).
BAJAJ = [
    {"at": "Skills SKILL SALES", "kind": "heading"},          
    {"at": "JOB DESCRIPTION", "kind": "heading"},
    {"at": "Job Purpose", "kind": "heading"},
    {"at": "Duties and Responsibilities", "kind": "heading"},
    {"at": "Canvassing and sourcing of New", "kind": "bullet"},
    {"at": "Revenue generations through Cross", "kind": "bullet"},
    {"at": "Gold Loans appraisal", "kind": "bullet"},
    {"at": "Customer Relationship and Follow-up", "kind": "bullet"},
]
AXIS = [
    {"at": "About Liability Sales", "kind": "heading"},
    {"at": "About the Role", "kind": "heading"},
    {"at": "Key Responsibilities", "kind": "heading"},
    {"at": "Identify sales opportunities for both", "kind": "bullet"},
    {"at": "Manage business relations with existing", "kind": "bullet"},
    {"at": "Achieve sales targets as assigned", "kind": "bullet"},
]


def nonws(s):
    return re.sub(r"\s+", "", s)


def strip_markers(s):
    return s.replace("\n\n### ", " ").replace("\n- ", " ")


def test_is_flat():
    assert is_flat(repair(FLAT["axis"]))
    assert not is_flat("a\n\nb\n\nc\n\nd")
    assert not is_flat("")
    assert is_flat("x" * 5000 + "\n" * 5)  # needs max(3, 5000/600) = 8.3 breaks
    assert not is_flat("x" * 5000 + "\n" * 9)


def test_pure_insertion_and_stability():
    for key, hints in (("axis", AXIS),):
        md = repair(FLAT[key])
        out = apply_format_hints(md, hints)
        assert out != md and not is_flat(out)
        assert nonws(strip_markers(out)) == nonws(md)
        assert "### " in out
        again = repair(out)
        assert repair(again) == again  # repair is stable on the result


def test_para_and_no_markers_only_whitespace():
    md = "Alpha beta gamma delta. Epsilon zeta eta theta."
    out = apply_format_hints(md, [{"at": "Epsilon zeta eta", "kind": "para"}])
    assert out == "Alpha beta gamma delta.\n\nEpsilon zeta eta theta."


def test_bad_and_out_of_order_hints_ignored():
    md = "Intro words here. Duties include testing. Skills needed are Python. More text follows."
    hints = [
        {"at": "Skills needed are", "kind": "para"},
        {"at": "Duties include testing", "kind": "para"},   # before the previous match -> ignored
        {"at": "missing phrase", "kind": "para"},
        {"at": "duties include", "kind": "para"},            # case-sensitive
        {"at": "Intro words here", "kind": "para"},          # position 0
        {"at": "ntro", "kind": "bullet"},                    # inside a word
        {"at": "More text", "kind": "weird"},
        "junk", None, {"at": 5, "kind": "para"},
    ]
    out = apply_format_hints(md, hints)
    assert out == "Intro words here. Duties include testing.\n\nSkills needed are Python. More text follows."


def test_long_or_mid_sentence_heading_becomes_para():
    md = "We hire people. Skills and the like are needed for this job and more. Next sentence."
    out = apply_format_hints(md, [{"at": "Skills and the like", "kind": "heading"}])
    assert "###" not in out and "\n\nSkills and the like" in out


def test_non_hint_input_untouched():
    assert apply_format_hints("abc def", None) == "abc def"
    assert apply_format_hints("abc def", "nope") == "abc def"
    assert apply_format_hints("", [{"at": "a", "kind": "para"}]) == ""


def test_normalize_bad_hints():
    raw = {"core_title": "Engineer", "format_hints": (
        [{"at": f"word {i} here", "kind": "Bullet"} for i in range(60)]
        + [{"at": "x" * 200, "kind": "para"}, {"at": "", "kind": "para"}, {"at": "ok", "kind": "nope"}, "str", 3, None])}
    hints = ax.normalize_metadata(raw)["format_hints"]
    assert len(hints) == 40 and hints[0] == {"at": "word 0 here", "kind": "bullet"}
    assert "format_hints" not in ax.normalize_metadata({"core_title": "Engineer", "format_hints": "oops"})
    assert ax.normalize_metadata({"format_hints": [{"at": "a b c", "kind": "para"}]}) == {}  # hints alone are not an answer


def test_prompt_marks_only_flat_items():
    flat = FLAT["axis"]
    shaped = "Intro\n\n### Duties\n\n- one\n- two\n- three\n- four\n\nMore text"
    p = ax.build_batch_extraction_prompt([{"company": "A", "title": "t", "raw_description": flat},
                                          {"company": "B", "title": "t", "raw_description": shaped}])
    assert "[batch_id=0] NEEDS_HINTS" in p and "[batch_id=1] NEEDS_HINTS" not in p and "format_hints" in p
    p2 = ax.build_batch_extraction_prompt([{"company": "B", "title": "t", "raw_description": shaped}])
    assert "format_hints" not in p2 and "NEEDS_HINTS" not in p2


def test_push_strips_hints_and_applies_them():
    row = {"fingerprint": "f", "company": "Bajaj", "title": "RM", "url": "https://x.example/1",
           "raw_description": FLAT["bajaj"], "structured_metadata": {"core_title": "RM", "format_hints": BAJAJ}}
    p = pg.to_params(row)
    assert "format_hints" not in json.loads(p["structured_metadata"])
    assert "format_hints" in row["structured_metadata"]  # caller's dict untouched
    assert p["cleaned_description"] == apply_format_hints(repair(FLAT["bajaj"]), BAJAJ)
    assert not is_flat(p["cleaned_description"])


def test_inline_glyphs_become_items_and_stacked_headings_keep_text():
    md = repair(FLAT["bajaj"])  # "Business•Revenue …" glyphs with no spaces
    assert "\n- Revenue generations through Cross Selling" in md and "•" not in md
    out = repair("Job Description\nKey Responsibilities\nDo things.")
    assert "Job Description" in out and "### Key Responsibilities" in out
