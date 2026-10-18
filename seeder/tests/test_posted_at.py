from runner import posted_at_or_now

NOW = "2026-10-18T12:00:00+00:00"


def test_posted_at_uses_plausible_date_and_rejects_future_or_ancient():
    assert posted_at_or_now("2026-10-10", NOW) == "2026-10-10T00:00:00+00:00"
    assert posted_at_or_now("2026-10-10T08:00:00Z", NOW) == "2026-10-10T08:00:00+00:00"
    assert posted_at_or_now("2028-04-07", NOW) == NOW
    assert posted_at_or_now("2020-01-01", NOW) == NOW
    assert posted_at_or_now("not a date", NOW) == NOW
    assert posted_at_or_now(None, NOW) == NOW


def test_postgres_upsert_sends_plausible_posted_at_and_keeps_the_earliest():
    from database import pg
    assert "LEAST(jobs.posted_at, EXCLUDED.posted_at)" in pg._UPSERT
    base = {"fingerprint": "f", "company": "C", "title": "T", "url": "https://x.example/1"}
    assert pg.to_params({**base, "date_posted": "2028-04-07"})["posted_at"] is None
    assert pg.to_params(base)["posted_at"] is None
    from datetime import datetime, timezone, timedelta
    recent = (datetime.now(timezone.utc) - timedelta(days=3)).date().isoformat()
    assert pg.to_params({**base, "date_posted": recent})["posted_at"].startswith(recent)
