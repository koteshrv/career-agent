from runner import posted_at_or_now

NOW = "2026-10-18T12:00:00+00:00"


def test_posted_at_uses_plausible_date_and_rejects_future_or_ancient():
    assert posted_at_or_now("2026-10-10", NOW) == "2026-10-10T00:00:00+00:00"
    assert posted_at_or_now("2026-10-10T08:00:00Z", NOW) == "2026-10-10T08:00:00+00:00"
    assert posted_at_or_now("2028-04-07", NOW) == NOW
    assert posted_at_or_now("2020-01-01", NOW) == NOW
    assert posted_at_or_now("not a date", NOW) == NOW
    assert posted_at_or_now(None, NOW) == NOW
