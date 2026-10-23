from fetcher.jd_fetcher import html_fragment_to_text
from fetcher.jd_markdown import to_markdown


def test_structured_text_becomes_markdown():
    text = ("Senior Engineer\nWe build things.\nResponsibilities:\n• Ship features\n• Review code\n"
            "Requirements\n- 5+ years of Python\n- Kafka\nBenefits:\nHealth insurance")
    assert to_markdown(text) == (
        "Senior Engineer\n\nWe build things.\n\n### Responsibilities\n\n- Ship features\n- Review code\n\n"
        "### Requirements\n\n- 5+ years of Python\n- Kafka\n\n### Benefits\n\nHealth insurance"
    )


def test_title_case_line_opening_a_list_is_its_heading():
    md = to_markdown("Intro text here.\nGeneral Profile\n- Expands skills\n- Works with supervision")
    assert "### General Profile\n\n- Expands skills\n- Works with supervision" in md


def test_sentences_are_not_headings():
    md = to_markdown("In this role, you will:\n- Lead the team\nLocation: Bengaluru")
    assert "###" not in md
    assert md == "In this role, you will:\n\n- Lead the team\n\nLocation: Bengaluru"


def test_soft_wrapped_lines_join_and_lone_glyphs_attach():
    assert to_markdown("We are looking for an engineer who\nlikes distributed systems.") == \
        "We are looking for an engineer who likes distributed systems."
    assert to_markdown("Skills\n•\njBASE Fundamentals\n•\nSQL") == "### Skills\n\n- jBASE Fundamentals\n- SQL"


def test_flat_text_splits_at_known_sections_and_caps_headings():
    flat = ("Use Your Power for Purpose. Our team builds medicines for patients worldwide and more. "
            "What You Will Achieve In this role, you will maintain the LMS. "
            "WHO ARE WE LOOKING FOR? Someone curious. Qualifications: A degree in science. " * 2)
    md = to_markdown(flat)
    assert "### What You Will Achieve\n\nIn this role" in md
    assert "### WHO ARE WE LOOKING FOR?" in md
    assert "### Qualifications\n\nA degree" in md


def test_flat_dash_list():
    flat = "Analog layout designer for advanced nodes, working with the global team. " * 6 + \
        "- Candidate works on block level - Should have 8+ years - Should know SerDes"
    md = to_markdown(flat)
    assert "- Candidate works on block level\n- Should have 8+ years\n- Should know SerDes" in md


def test_escapes_and_rules():
    md = to_markdown("Pay <5 LPA\n> not a quote\n# LI-Hybrid\n-----\nEnd text")
    assert "&lt;5 LPA" in md and "\\> not a quote" in md and "\\# LI-Hybrid" in md and "---" not in md


def test_idempotent():
    for t in ("A\nRESPONSIBILITIES\n1. One\n2. Two\nKRA &KPI’s :\n- x", "x" * 500, "", None):
        once = to_markdown(t)
        assert to_markdown(once) == once


def test_html_converter_keeps_markers():
    html = "&lt;h2&gt;About&lt;/h2&gt;&lt;p&gt;We hire.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;li&gt;Go&lt;/li&gt;&lt;/ul&gt;"
    text = html_fragment_to_text(html)
    assert text == "### About\nWe hire.\n- Python\n- Go"
    assert to_markdown(text) == "### About\n\nWe hire.\n\n- Python\n- Go"


def test_repair_decodes_entities_and_keeps_title_dashes():
    from fetcher.jd_markdown import repair
    text = "Front Line Manager - BCM - Commercial Leasing &amp; Lending Ready to turn bold ideas into impact? " * 3
    out = repair(text)
    assert "&amp;" not in out and "Leasing & Lending" in out
    assert out.startswith("Front Line Manager - BCM - Commercial") and "\n- BCM" not in out
    assert repair("&lt;h2&gt;About&lt;/h2&gt;&lt;p&gt;We hire.&lt;/p&gt;") == "### About\n\nWe hire."
    assert repair(repair(text)) == repair(text)


def test_repair_drops_invisible_spacers_and_empty_headings():
    from fetcher.jd_markdown import repair
    md = repair("### Role Purpose\n\nText.\n\n### ͏\n\n### ͏\n\nMandatory Skills: X .\n\n## ​\n\nEnd.")
    assert md == "### Role Purpose\n\nText.\n\nMandatory Skills: X .\n\nEnd."
    assert repair(md) == md
